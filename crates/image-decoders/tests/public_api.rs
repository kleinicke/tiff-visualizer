use scientific_image_decoders::{decode_netpbm, decode_pfm, DecodeError};

#[test]
fn decodes_binary_pgm_through_public_api() {
    let mut encoded = b"P5\n2 1\n255\n".to_vec();
    encoded.extend_from_slice(&[7, 249]);

    let mut decoded = decode_netpbm(&encoded).expect("PGM should decode");
    assert_eq!(
        (decoded.width(), decoded.height(), decoded.channels()),
        (2, 1, 1)
    );
    assert_eq!(decoded.sample_kind(), 1);
    assert_eq!(decoded.take_data_as_u8().unwrap(), vec![7, 249]);
    assert!(
        decoded.take_data_as_u8().is_err(),
        "pixel buffers are one-shot"
    );
}

#[test]
fn decodes_little_endian_pfm_through_public_api() {
    let mut encoded = b"Pf\n2 1\n-1.0\n".to_vec();
    encoded.extend_from_slice(&1.5f32.to_le_bytes());
    encoded.extend_from_slice(&(-2.0f32).to_le_bytes());

    let mut decoded = decode_pfm(&encoded, true).expect("PFM should decode");
    assert_eq!(
        (decoded.width(), decoded.height(), decoded.channels()),
        (2, 1, 1)
    );
    assert_eq!(decoded.take_data_as_f32().unwrap(), vec![1.5, -2.0]);
}

#[test]
fn decode_error_is_a_normal_rust_error() {
    let error = DecodeError::new("bad bytes");
    let as_error: &dyn std::error::Error = &error;
    assert_eq!(as_error.to_string(), "bad bytes");
}

/// Code-block shares decoded separately finish to exactly the whole decode's
/// samples, however many shares there are.
#[cfg(feature = "jpeg2000")]
#[test]
fn jpeg2000_code_block_shares_match_whole_decode() {
    use scientific_image_decoders::{
        decode_jpeg2000_fast, decode_jpeg2000_from_parts, jpeg2000_code_block_part, Jpeg2000Request,
    };

    let samples: [&[u8]; 4] = [
        include_bytes!("../../../test-samples/standalone_rgb8.jp2"),
        include_bytes!("../../../test-samples/standalone_gray12.jp2"),
        include_bytes!("../../../test-samples/standalone_gray8.j2k"),
        include_bytes!("../../../test-samples/standalone_rgb16_htj2k.j2k"),
    ];
    let all = Jpeg2000Request::default();
    for data in samples {
        let mut whole = decode_jpeg2000_fast(data, all).expect("whole decode");
        let expected = whole.take_data_as_f32().unwrap();
        for parts in [1_u32, 2, 5] {
            let shares: Vec<Vec<f32>> = (0..parts)
                .map(|part| jpeg2000_code_block_part(data, part, parts, all).expect("share"))
                .collect();
            let lengths: Vec<usize> = shares.iter().map(Vec::len).collect();
            let mut joined = decode_jpeg2000_from_parts(data, shares.concat(), &lengths, all)
                .expect("decode from shares");
            assert_eq!(
                joined.take_data_as_f32().unwrap(),
                expected,
                "{parts} shares"
            );
        }
        // A share missing its last coefficient does not fit the codestream.
        let mut short = jpeg2000_code_block_part(data, 0, 1, all).unwrap();
        short.pop();
        let length = short.len();
        assert!(decode_jpeg2000_from_parts(data, short, &[length], all).is_err());
        assert!(jpeg2000_code_block_part(data, 2, 2, all).is_err());
    }
}

/// A region decoded on its own holds the samples of the whole decode, at every
/// resolution level, with tiles, both wavelets, HTJ2K and quality layers.
#[cfg(feature = "jpeg2000")]
#[test]
fn jpeg2000_regions_match_the_whole_decode() {
    use scientific_image_decoders::{decode_jpeg2000_fast, jpeg2000_layout, Jpeg2000Request};

    let folder = concat!(env!("CARGO_MANIFEST_DIR"), "/../../test-samples");
    let mut compared = 0;
    let standalone = ["rgb8.jp2", "gray12.jp2", "gray8.j2k", "rgb16_htj2k.j2k"]
        .map(|name| format!("{folder}/standalone_{name}").into());
    let samples = std::fs::read_dir(format!("{folder}/jpeg2000"))
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .chain(standalone);
    for path in samples {
        let data = std::fs::read(&path).unwrap();
        let Ok((width, height, reductions)) = jpeg2000_layout(&data) else {
            continue;
        };
        for reduction in 0..=reductions {
            let request = Jpeg2000Request {
                reduction,
                ..Jpeg2000Request::default()
            };
            let mut whole = decode_jpeg2000_fast(&data, request).unwrap();
            let (w, h) = (whole.width(), whole.height());
            if reductions > 0 {
                let factor = 1 << reduction;
                assert_eq!((w, h), (width.div_ceil(factor), height.div_ceil(factor)));
            }
            let channels = whole.channels() as usize;
            let expected = whole.take_data_as_f32().unwrap();
            let regions = [
                [0, 0, w, h],
                [w / 3, h / 2, (w / 4).max(1), (h / 3).max(1)],
                [w / 2, h / 5, 1, 1],
                [w - 1, h - 1, 9, 9],
                [w / 7, 0, (w / 2).max(1), 3],
            ];
            for region in regions {
                let request = Jpeg2000Request {
                    region: Some(region),
                    ..request
                };
                let Ok(mut part) = decode_jpeg2000_fast(&data, request) else {
                    // Subsampled components have no region of their own.
                    assert_eq!(reductions, 0, "{path:?}");
                    continue;
                };
                let [x, y, rw, rh] = region;
                let (rw, rh) = (rw.min(w - x), rh.min(h - y));
                assert_eq!((part.width(), part.height()), (rw, rh), "{path:?}");
                let rows = (y..y + rh).flat_map(|row| {
                    let start = (row * w + x) as usize * channels;
                    &expected[start..start + rw as usize * channels]
                });
                let samples = part.take_data_as_f32().unwrap();
                let worst = samples
                    .iter()
                    .zip(rows)
                    .map(|(a, b)| (a - b).abs())
                    .fold(0.0, f32::max);
                assert_eq!(worst, 0.0, "{path:?} at 1/2^{reduction}, {region:?}");
                compared += 1;
            }
        }
    }
    assert!(compared > 300, "only {compared} regions compared");
}

/// HTJ2K (Part 15) colour codestreams from OpenJPH decode losslessly, with the
/// reversible colour transform undone: the generator's samples come back.
#[cfg(feature = "jpeg2000")]
#[test]
fn htj2k_colour_codestreams_decode_exactly() {
    use scientific_image_decoders::{decode_jpeg2000_fast, Jpeg2000Request};

    let pattern =
        |x: usize, y: usize| ((x as f64 / 5.0).sin() * (y as f64 / 4.0).cos() + 1.0) / 2.0;
    let cases: [(&[u8], f64, f64); 2] = [
        (
            include_bytes!("../../../test-samples/standalone_rgb8_htj2k.j2k"),
            255.0,
            2.0,
        ),
        (
            include_bytes!("../../../test-samples/standalone_rgb16_htj2k.j2k"),
            65535.0,
            3.0,
        ),
    ];
    for (data, scale, third) in cases {
        let mut decoded =
            decode_jpeg2000_fast(data, Jpeg2000Request::default()).expect("HTJ2K decode");
        assert_eq!(
            (decoded.width(), decoded.height(), decoded.channels()),
            (64, 48, 3)
        );
        let samples = decoded.take_data_as_f32().unwrap();
        for y in 0..48 {
            for x in 0..64 {
                let value = (pattern(x, y) * scale).floor();
                let expected = [value, scale - value, (value / third).floor()];
                let at = (y * 64 + x) * 3;
                assert_eq!(
                    samples[at..at + 3],
                    expected.map(|v| v as f32),
                    "({x}, {y})"
                );
            }
        }
    }
}
