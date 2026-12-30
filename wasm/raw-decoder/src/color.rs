//! From white-balanced camera colours to linear sRGB.

pub type Matrix = [[f32; 3]; 3];

/// Linear sRGB to XYZ, both with the D65 white.
const SRGB_TO_XYZ: Matrix = [
    [0.412_453, 0.357_580, 0.180_423],
    [0.212_671, 0.715_160, 0.072_169],
    [0.019_334, 0.119_193, 0.950_227],
];

fn multiply(a: &Matrix, b: &Matrix) -> Matrix {
    let mut out = [[0.0; 3]; 3];
    for (row, line) in out.iter_mut().enumerate() {
        for (column, value) in line.iter_mut().enumerate() {
            *value = (0..3).map(|k| a[row][k] * b[k][column]).sum();
        }
    }
    out
}

fn invert(m: &Matrix) -> Option<Matrix> {
    let minor = |r: usize, c: usize| {
        let (r1, r2) = ((r + 1) % 3, (r + 2) % 3);
        let (c1, c2) = ((c + 1) % 3, (c + 2) % 3);
        m[r1][c1] * m[r2][c2] - m[r1][c2] * m[r2][c1]
    };
    let determinant: f32 = (0..3).map(|c| m[0][c] * minor(0, c)).sum();
    if !determinant.is_finite() || determinant.abs() < 1e-6 {
        return None;
    }
    let mut out = [[0.0; 3]; 3];
    for (row, line) in out.iter_mut().enumerate() {
        for (column, value) in line.iter_mut().enumerate() {
            *value = minor(column, row) / determinant;
        }
    }
    Some(out)
}

/// The matrix for a camera whose `xyz_to_cam` is known, scaled so that a white
/// balanced grey stays grey. Also the white balance for daylight.
pub fn camera_to_srgb(xyz_to_cam: &Matrix) -> Option<(Matrix, [f32; 3])> {
    let mut srgb_to_cam = multiply(xyz_to_cam, &SRGB_TO_XYZ);
    let mut daylight = [1.0; 3];
    for (row, gain) in srgb_to_cam.iter_mut().zip(&mut daylight) {
        let sum: f32 = row.iter().sum();
        if !sum.is_finite() || sum <= 1e-6 {
            return None;
        }
        row.iter_mut().for_each(|value| *value /= sum);
        *gain = 1.0 / sum;
    }
    Some((invert(&srgb_to_cam)?, daylight))
}

/// The sRGB tone curve.
pub fn encode(linear: f32) -> f32 {
    if linear <= 0.003_130_8 {
        linear.max(0.0) * 12.92
    } else {
        1.055 * linear.min(1.0).powf(1.0 / 2.4) - 0.055
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_camera_that_sees_xyz_needs_the_srgb_matrix() {
        let identity = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]];
        let (matrix, daylight) = camera_to_srgb(&identity).unwrap();
        // D65 white in XYZ is (0.95, 1, 1.09).
        assert!((daylight[0] - 1.0 / 0.950_456).abs() < 1e-4);
        assert!((daylight[2] - 1.0 / 1.088_754).abs() < 1e-4);
        // Balanced grey stays grey.
        for row in matrix {
            assert!((row.iter().sum::<f32>() - 1.0).abs() < 1e-4);
        }
        assert!((matrix[0][0] - 3.2406 * 0.9505).abs() < 1e-2);
    }

    #[test]
    fn a_useless_matrix_is_refused() {
        assert!(camera_to_srgb(&[[0.0; 3]; 3]).is_none());
        assert!(camera_to_srgb(&[[1.0, 1.0, 1.0]; 3]).is_none());
    }
}
