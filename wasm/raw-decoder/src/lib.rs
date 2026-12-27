//! Camera raw photos: the sensor's stored values and what it takes to turn
//! them into colours.
//!
//! The formats are read by the vendored `rawler` (`crates/rawler`). It panics
//! on some damaged files, so this module runs in a worker of its own that is
//! thrown away after each photo; a panic then ends that worker and nothing
//! else. The module is only fetched when somebody asks for sensor values.
//!
//! The mosaic is handed over as stored. Black level, white balance, colour
//! matrix and brightness are applied while drawing (`media/modules/debayer.ts`),
//! so the values under the pointer stay the camera's own.

mod color;
mod sensor;

pub use sensor::{read_sensor, Sensor};
use wasm_bindgen::prelude::*;

/// Reports the reason of a crash to the console.
#[wasm_bindgen(start)]
fn start() {
    #[cfg(feature = "console_error_panic_hook")]
    console_error_panic_hook::set_once();
}

#[wasm_bindgen]
pub struct RawPhoto {
    inner: Sensor,
}

#[wasm_bindgen]
impl RawPhoto {
    #[wasm_bindgen(getter)]
    pub fn width(&self) -> usize {
        self.inner.width
    }
    #[wasm_bindgen(getter)]
    pub fn height(&self) -> usize {
        self.inner.height
    }
    /// 1 for a mosaic or a monochrome sensor, 3 for finished colours.
    #[wasm_bindgen(getter)]
    pub fn channels(&self) -> usize {
        self.inner.channels
    }
    /// JSON; see `Sensor::metadata`.
    #[wasm_bindgen(getter)]
    pub fn metadata(&self) -> String {
        self.inner.metadata()
    }
    /// Whether the samples are 32-bit floats.
    #[wasm_bindgen(getter)]
    pub fn is_float(&self) -> bool {
        !self.inner.floats.is_empty()
    }
    /// Moves the samples out; the photo is empty afterwards.
    pub fn take_u16(&mut self) -> Vec<u16> {
        std::mem::take(&mut self.inner.samples)
    }
    pub fn take_f32(&mut self) -> Vec<f32> {
        std::mem::take(&mut self.inner.floats)
    }
}

#[wasm_bindgen]
pub fn decode_camera_raw(file: Vec<u8>) -> Result<RawPhoto, JsValue> {
    read_sensor(file)
        .map(|inner| RawPhoto { inner })
        .map_err(|error| JsValue::from_str(&error))
}
