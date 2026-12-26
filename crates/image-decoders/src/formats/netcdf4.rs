//! NetCDF-4 (and plain HDF5) files, read into the classic decoder's model.
//!
//! NetCDF-4 is HDF5 underneath: variables are datasets, dimensions are
//! dimension scales carrying `_Netcdf4Dimid`, and each variable lists its
//! dimension ids in `_Netcdf4Coordinates`. This module turns that into the
//! same `Dimension`/`Variable` lists a CDF header produces, so selection, CF
//! masking, planes and metadata all run through the classic code path.
//!
//! Only the variables a decode actually reads are decompressed, into a
//! classic-layout big-endian buffer. Groups are flattened to `group/name`.
//! An HDF5 file without NetCDF conventions (h5py output) still opens: an axis
//! with no matching dimension scale gets a `phony_dim_N`, as netCDF-C names it.
//!
//! The reader is `hdf5-pure`, which lives in the heavy-codec module only.

use super::{default_fill, type_size, AttrValue, Dimension, Variable};
use crate::DecodeError;
use hdf5_pure::{AttrValue as H5Attr, DType, File, MaxExtent};
use std::collections::{HashMap, HashSet};

/// HDF5 attributes that only carry NetCDF-4 or dimension-scale bookkeeping.
fn is_internal_attribute(name: &str) -> bool {
    matches!(
        name,
        "CLASS" | "NAME" | "REFERENCE_LIST" | "DIMENSION_LIST" | "_NCProperties" | "_nc3_strict"
    ) || name.starts_with("_Netcdf4")
}

/// The NetCDF type code of a numeric HDF5 datatype.
fn nc_type(dtype: &DType) -> Option<u32> {
    Some(match dtype {
        DType::I8 => 1,
        DType::I16 => 3,
        DType::I32 => 4,
        DType::F32 => 5,
        DType::F64 => 6,
        DType::U8 => 7,
        DType::U16 => 8,
        DType::U32 => 9,
        DType::I64 => 10,
        DType::U64 => 11,
        _ => return None,
    })
}

#[allow(
    clippy::cast_precision_loss,
    reason = "attribute values are shown and compared as f64, like classic ones"
)]
fn convert_attribute(value: &H5Attr) -> Option<AttrValue> {
    fn nums<T: Copy + Into<f64>>(v: &[T]) -> AttrValue {
        if let [one] = v {
            AttrValue::Num((*one).into())
        } else {
            AttrValue::NumArr(v.iter().map(|&x| x.into()).collect())
        }
    }
    Some(match value {
        H5Attr::F32(v) => AttrValue::Num(f64::from(*v)),
        H5Attr::F64(v) => AttrValue::Num(*v),
        H5Attr::I8(v) => AttrValue::Num(f64::from(*v)),
        H5Attr::I16(v) => AttrValue::Num(f64::from(*v)),
        H5Attr::I32(v) => AttrValue::Num(f64::from(*v)),
        H5Attr::I64(v) => AttrValue::Num(*v as f64),
        H5Attr::U8(v) => AttrValue::Num(f64::from(*v)),
        H5Attr::U16(v) => AttrValue::Num(f64::from(*v)),
        H5Attr::U32(v) => AttrValue::Num(f64::from(*v)),
        H5Attr::U64(v) => AttrValue::Num(*v as f64),
        H5Attr::F32Array(v) => nums(v),
        H5Attr::F64Array(v) => nums(v),
        H5Attr::I8Array(v) => nums(v),
        H5Attr::I16Array(v) => nums(v),
        H5Attr::I32Array(v) => nums(v),
        H5Attr::U8Array(v) => nums(v),
        H5Attr::U16Array(v) => nums(v),
        H5Attr::U32Array(v) => nums(v),
        H5Attr::I64Array(v) => nums(&v.iter().map(|&x| x as f64).collect::<Vec<_>>()),
        H5Attr::U64Array(v) => nums(&v.iter().map(|&x| x as f64).collect::<Vec<_>>()),
        H5Attr::String(s)
        | H5Attr::AsciiString(s)
        | H5Attr::VarLenString(s)
        | H5Attr::VarLenAsciiString(s)
        | H5Attr::StringSized { value: s, .. }
        | H5Attr::AsciiStringSized { value: s, .. } => {
            AttrValue::Str(s.trim_end_matches('\0').to_string())
        }
        H5Attr::StringArray(v)
        | H5Attr::AsciiStringArray(v)
        | H5Attr::VarLenStringArray(v)
        | H5Attr::VarLenAsciiStringArray(v)
        | H5Attr::StringArraySized { values: v, .. }
        | H5Attr::AsciiStringArraySized { values: v, .. } => AttrValue::Str(v.join(", ")),
        _ => return None,
    })
}

fn integer_attribute(value: Option<&H5Attr>) -> Option<i64> {
    match value? {
        H5Attr::I32(v) => Some(i64::from(*v)),
        H5Attr::I32Array(v) if v.len() == 1 => Some(i64::from(v[0])),
        H5Attr::I64(v) => Some(*v),
        _ => None,
    }
}

fn integer_list(value: Option<&H5Attr>) -> Option<Vec<i64>> {
    match value? {
        H5Attr::I32(v) => Some(vec![i64::from(*v)]),
        H5Attr::I32Array(v) => Some(v.iter().map(|&x| i64::from(x)).collect()),
        H5Attr::I64Array(v) => Some(v.clone()),
        _ => None,
    }
}

fn string_attribute(value: Option<&H5Attr>) -> Option<&str> {
    match value? {
        H5Attr::String(s)
        | H5Attr::AsciiString(s)
        | H5Attr::StringSized { value: s, .. }
        | H5Attr::AsciiStringSized { value: s, .. } => Some(s.trim_end_matches('\0')),
        _ => None,
    }
}

fn h5_error(e: impl std::fmt::Display) -> DecodeError {
    DecodeError::new(format!("NetCDF-4/HDF5: {e}"))
}

/// One dataset, as found while walking the groups.
struct Entry {
    /// Absolute HDF5 path, e.g. `/sub/elev`.
    path: String,
    /// Group the dataset sits in (`""` for the root).
    group: String,
    shape: Vec<u64>,
    unlimited_first: bool,
    dtype: DType,
    attrs: HashMap<String, H5Attr>,
    /// No fill value is defined on the dataset: netCDF-C's "no fill" mode,
    /// in which bytes have no default fill.
    no_fill: bool,
}

impl Entry {
    fn basename(&self) -> &str {
        self.path.rsplit('/').next().unwrap_or(&self.path)
    }
    fn is_dimension_scale(&self) -> bool {
        self.shape.len() == 1
            && string_attribute(self.attrs.get("CLASS")) == Some("DIMENSION_SCALE")
    }
    /// netCDF-C marks a dimension that has no coordinate variable this way.
    fn is_bare_dimension(&self) -> bool {
        string_attribute(self.attrs.get("NAME"))
            .is_some_and(|n| n.starts_with("This is a netCDF dimension but not a netCDF variable"))
    }
}

fn walk(file: &File, group: &str, out: &mut Vec<Entry>, depth: usize) -> Result<(), DecodeError> {
    // Groups nest only as far as a real file plausibly does; a cycle through
    // hard links must not recurse forever.
    if depth > 32 {
        return Ok(());
    }
    let handle = if group.is_empty() {
        file.root()
    } else {
        file.group(group).map_err(h5_error)?
    };
    for name in handle.datasets().map_err(h5_error)? {
        let path = format!("{group}/{name}");
        let Ok(dataset) = file.dataset(&path) else {
            continue;
        };
        let (Ok(shape), Ok(dtype)) = (dataset.shape(), dataset.dtype()) else {
            continue;
        };
        let unlimited_first = matches!(
            dataset.maxshape().ok().flatten().as_deref(),
            Some([MaxExtent::Unlimited, ..])
        );
        out.push(Entry {
            path,
            group: group.to_string(),
            shape,
            unlimited_first,
            dtype,
            attrs: dataset.attrs().unwrap_or_default(),
            no_fill: !matches!(dataset.fill_value::<f64>(), Ok(Some(_))),
        });
    }
    for name in handle.groups().map_err(h5_error)? {
        walk(file, &format!("{group}/{name}"), out, depth + 1)?;
    }
    Ok(())
}

/// Dimension scales a group can see: its own, then each ancestor's.
fn visible(dimension_group: &[String], group: &str) -> Vec<usize> {
    let mut scope = group.to_string();
    let mut out = Vec::new();
    loop {
        out.extend((0..dimension_group.len()).filter(|&d| dimension_group[d] == scope));
        if scope.is_empty() {
            return out;
        }
        scope.truncate(scope.rfind('/').unwrap_or(0));
    }
}

/// The datasets a decode may read, by variable index.
pub(super) struct Source {
    file: File,
    paths: Vec<String>,
    shapes: Vec<Vec<usize>>,
}

/// Read the structure of a NetCDF-4/HDF5 file: dimensions, then variables.
#[allow(clippy::too_many_lines)]
pub(super) fn open(data: Vec<u8>) -> Result<(Vec<Dimension>, Vec<Variable>, Source), DecodeError> {
    let file = File::from_bytes(data).map_err(h5_error)?;
    let mut entries = Vec::new();
    walk(&file, "", &mut entries, 0)?;

    // Dimension scales first: their names, sizes and netCDF ids.
    let mut dimensions: Vec<Dimension> = Vec::new();
    let mut dimension_group: Vec<String> = Vec::new();
    let mut by_id: HashMap<i64, usize> = HashMap::new();
    let mut scale_of_entry: HashMap<usize, usize> = HashMap::new();
    for (i, entry) in entries.iter().enumerate() {
        if !entry.is_dimension_scale() {
            continue;
        }
        let index = dimensions.len();
        if let Some(id) = integer_attribute(entry.attrs.get("_Netcdf4Dimid")) {
            by_id.insert(id, index);
        }
        scale_of_entry.insert(i, index);
        dimensions.push(Dimension {
            name: entry.basename().to_string(),
            size: usize::try_from(entry.shape[0]).unwrap_or(usize::MAX),
            unlimited: entry.unlimited_first,
        });
        dimension_group.push(entry.group.clone());
    }
    // A name used in two groups is qualified with its group, like a variable.
    let mut seen: HashMap<String, usize> = HashMap::new();
    for d in &dimensions {
        *seen.entry(d.name.clone()).or_default() += 1;
    }
    for (d, group) in dimensions.iter_mut().zip(&dimension_group) {
        if seen[&d.name] > 1 && !group.is_empty() {
            d.name = format!("{}/{}", group.trim_start_matches('/'), d.name);
        }
    }

    let mut variables = Vec::new();
    let mut paths = Vec::new();
    let mut shapes = Vec::new();
    let mut phony: HashMap<(String, u64, usize), usize> = HashMap::new();
    for (i, entry) in entries.iter().enumerate() {
        let Some(var_type) = nc_type(&entry.dtype) else {
            continue;
        };
        if entry.is_dimension_scale() && entry.is_bare_dimension() {
            continue;
        }
        let rank = entry.shape.len();
        let listed: Option<Vec<usize>> = integer_list(entry.attrs.get("_Netcdf4Coordinates"))
            .filter(|ids| ids.len() == rank)
            .and_then(|ids| ids.iter().map(|id| by_id.get(id).copied()).collect());
        let dim_ids = if let Some(ids) = listed {
            ids
        } else if let Some(&own) = scale_of_entry.get(&i) {
            vec![own]
        } else {
            // No NetCDF bookkeeping: match each axis to a visible scale of
            // that length, else to a phony dimension shared by length.
            let scope = visible(&dimension_group, &entry.group);
            let mut ids: Vec<usize> = Vec::with_capacity(rank);
            for (axis, &len) in entry.shape.iter().enumerate() {
                let matched = scope.iter().copied().find(|&d| {
                    !ids.contains(&d)
                        && (dimensions[d].size as u64 == len
                            || (axis == 0 && dimensions[d].unlimited))
                });
                let id = matched.unwrap_or_else(|| {
                    let repeat = entry.shape[..axis].iter().filter(|&&l| l == len).count();
                    *phony
                        .entry((entry.group.clone(), len, repeat))
                        .or_insert_with(|| {
                            dimensions.push(Dimension {
                                name: String::new(),
                                size: usize::try_from(len).unwrap_or(usize::MAX),
                                unlimited: false,
                            });
                            dimension_group.push(entry.group.clone());
                            dimensions.len() - 1
                        })
                });
                ids.push(id);
            }
            ids
        };
        let mut attrs: Vec<(String, AttrValue)> = entry
            .attrs
            .iter()
            .filter(|(k, _)| !is_internal_attribute(k))
            .filter_map(|(k, v)| convert_attribute(v).map(|v| (k.clone(), v)))
            .collect();
        attrs.sort_by(|a, b| a.0.cmp(&b.0));
        variables.push(Variable {
            name: entry.path.trim_start_matches('/').to_string(),
            dim_ids,
            attrs,
            var_type,
            vsize: 0,
            begin: 0.0,
            no_fill: entry.no_fill,
        });
        paths.push(entry.path.clone());
        shapes.push(
            entry
                .shape
                .iter()
                .map(|&l| usize::try_from(l).unwrap_or(usize::MAX))
                .collect(),
        );
    }

    // Phony dimensions are numbered in the order they were made.
    let mut next = 0;
    for d in &mut dimensions {
        if d.name.is_empty() {
            d.name = format!("phony_dim_{next}");
            next += 1;
        }
    }
    // An unlimited dimension is as long as its longest variable.
    for (variable, shape) in variables.iter().zip(&shapes) {
        for (&id, &len) in variable.dim_ids.iter().zip(shape) {
            if dimensions[id].unlimited {
                dimensions[id].size = dimensions[id].size.max(len);
            }
        }
    }
    // A variable that disagrees with its dimensions is left out rather than
    // read with the wrong strides.
    let keep: HashSet<usize> = (0..variables.len())
        .filter(|&v| {
            variables[v]
                .dim_ids
                .iter()
                .zip(&shapes[v])
                .all(|(&id, &len)| {
                    let d = &dimensions[id];
                    len == d.size || (d.unlimited && len <= d.size)
                })
        })
        .collect();
    let mut kept_variables = Vec::with_capacity(keep.len());
    let (mut kept_paths, mut kept_shapes) = (Vec::new(), Vec::new());
    for (v, ((variable, path), shape)) in variables.into_iter().zip(paths).zip(shapes).enumerate() {
        if keep.contains(&v) {
            kept_variables.push(variable);
            kept_paths.push(path);
            kept_shapes.push(shape);
        }
    }
    Ok((
        dimensions,
        kept_variables,
        Source {
            file,
            paths: kept_paths,
            shapes: kept_shapes,
        },
    ))
}

/// Big-endian bytes of one sample of `var_type`.
#[allow(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "fill values are integers of the variable's own type"
)]
fn encode(var_type: u32, value: f64) -> Vec<u8> {
    match var_type {
        1 => (value as i8).to_be_bytes().to_vec(),
        3 => (value as i16).to_be_bytes().to_vec(),
        4 => (value as i32).to_be_bytes().to_vec(),
        5 => (value as f32).to_be_bytes().to_vec(),
        6 => value.to_be_bytes().to_vec(),
        7 => (value as u8).to_be_bytes().to_vec(),
        8 => (value as u16).to_be_bytes().to_vec(),
        9 => (value as u32).to_be_bytes().to_vec(),
        10 => (value as i64).to_be_bytes().to_vec(),
        _ => (value as u64).to_be_bytes().to_vec(),
    }
}

macro_rules! be_bytes {
    ($values:expr) => {
        $values
            .map_err(h5_error)?
            .iter()
            .flat_map(|v| v.to_be_bytes())
            .collect::<Vec<u8>>()
    };
}

impl Source {
    /// Decompress the `needed` variables into one buffer laid out like a
    /// classic file without records, and point each variable's `begin` at
    /// its samples. Dimensions lose their record flag, because the buffer
    /// stores every variable contiguously. Of the first variable, only the
    /// entry `pinned` names is read along each axis it pins, so the buffer
    /// holds it with that axis one long; chunks outside are not decompressed.
    pub(super) fn load(
        &self,
        variables: &mut [Variable],
        dimensions: &mut [Dimension],
        needed: &[usize],
        pinned: &[Option<usize>],
    ) -> Result<Vec<u8>, DecodeError> {
        for d in dimensions.iter_mut() {
            d.unlimited = false;
        }
        let mut out: Vec<u8> = Vec::new();
        let mut done = HashSet::new();
        for (order, &i) in needed.iter().enumerate() {
            if !done.insert(i) {
                continue;
            }
            let variable = &mut variables[i];
            let dataset = self.file.dataset(&self.paths[i]).map_err(h5_error)?;
            // The region to read. An entry past the end of a variable shorter
            // than its unlimited dimension is empty here and filled below.
            let pin = |axis: usize| pinned.get(axis).copied().flatten().filter(|_| order == 0);
            let lengths = &self.shapes[i];
            let start: Vec<u64> = (0..lengths.len())
                .map(|axis| pin(axis).filter(|&p| p < lengths[axis]).unwrap_or(0) as u64)
                .collect();
            let shape: Vec<usize> = lengths
                .iter()
                .enumerate()
                .map(|(axis, &len)| pin(axis).map_or(len, |p| usize::from(p < len)))
                .collect();
            let count: Vec<u64> = shape.iter().map(|&n| n as u64).collect();
            let bytes = match variable.var_type {
                1 => be_bytes!(dataset.read_i8_region(&start, &count)),
                3 => be_bytes!(dataset.read_i16_region(&start, &count)),
                4 => be_bytes!(dataset.read_i32_region(&start, &count)),
                5 => be_bytes!(dataset.read_f32_region(&start, &count)),
                6 => be_bytes!(dataset.read_f64_region(&start, &count)),
                7 => dataset.read_u8_region(&start, &count).map_err(h5_error)?,
                8 => be_bytes!(dataset.read_u16_region(&start, &count)),
                9 => be_bytes!(dataset.read_u32_region(&start, &count)),
                10 => be_bytes!(dataset.read_i64_region(&start, &count)),
                _ => be_bytes!(dataset.read_u64_region(&start, &count)),
            };
            let size = type_size(variable.var_type).unwrap_or(1);
            let full: Vec<usize> = variable
                .dim_ids
                .iter()
                .enumerate()
                .map(|(axis, &d)| pin(axis).map_or(dimensions[d].size, |_| 1))
                .collect();
            let total = full
                .iter()
                .try_fold(size, |acc, &n| acc.checked_mul(n))
                .ok_or_else(|| DecodeError::new("NetCDF-4/HDF5: variable size overflows"))?;
            if bytes.len() != shape.iter().product::<usize>() * size {
                return Err(DecodeError::new(format!(
                    "NetCDF-4/HDF5: {} read {} bytes for shape {shape:?}",
                    variable.name,
                    bytes.len()
                )));
            }
            out.try_reserve(total + 3).map_err(|_| {
                DecodeError::new("NetCDF-4/HDF5: not enough memory for the variable")
            })?;
            variable.begin = out.len() as f64;
            if shape == full {
                out.extend_from_slice(&bytes);
            } else {
                // A variable shorter than its unlimited dimension: the rest
                // reads as the fill value, as netCDF-C reports it.
                let fill = super::attr_numbers(&variable.attrs, "_FillValue")
                    .first()
                    .copied()
                    .or_else(|| default_fill(variable.var_type))
                    .unwrap_or(0.0);
                let fill = encode(variable.var_type, fill);
                let inner: usize = full[1..].iter().product();
                let src_inner: usize = shape[1..].iter().product();
                if inner == src_inner {
                    out.extend_from_slice(&bytes);
                    for _ in shape[0] * inner..full[0] * inner {
                        out.extend_from_slice(&fill);
                    }
                } else {
                    // Rare: an unlimited axis after the first. Map each
                    // sample by its coordinates.
                    let count = total / size;
                    let mut coords = vec![0usize; full.len()];
                    for _ in 0..count {
                        let inside = coords.iter().zip(&shape).all(|(c, l)| c < l);
                        if inside {
                            let src = coords
                                .iter()
                                .zip(&shape)
                                .fold(0usize, |acc, (c, l)| acc * l + c);
                            out.extend_from_slice(&bytes[src * size..(src + 1) * size]);
                        } else {
                            out.extend_from_slice(&fill);
                        }
                        for axis in (0..full.len()).rev() {
                            coords[axis] += 1;
                            if coords[axis] < full[axis] {
                                break;
                            }
                            coords[axis] = 0;
                        }
                    }
                }
            }
            variable.vsize = u32::try_from(total).unwrap_or(u32::MAX);
            out.resize(out.len().next_multiple_of(4), 0);
        }
        Ok(out)
    }
}
