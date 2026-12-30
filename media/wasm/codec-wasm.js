/* @ts-self-types="./tiff_wasm.d.ts" */

/**
 * What a file holds besides its picture (`formats/contents.rs`): the list,
 * a text, rows of a table, a column or an embedded file.
 *
 * Present only in the codec module, whose HDF5 reader it needs: opening a
 * picture asks for none of this.
 */
export class ContentsAnswer {
    static __wrap(ptr) {
        const obj = Object.create(ContentsAnswer.prototype);
        obj.__wbg_ptr = ptr;
        Object.defineProperty(obj, '__wbg_inst', { value: __wbg_instance_id, writable: true });

        ContentsAnswerFinalization.register(obj, { ptr, instance: __wbg_instance_id }, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        ContentsAnswerFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        __wbg_call_guard();
        if (this.__wbg_inst === __wbg_instance_id) wasm.__wbg_contentsanswer_free(ptr, 0);

    }
    /**
     * @returns {string}
     */
    get json() {
        let deferred1_0;
        let deferred1_1;
        try {
            if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
                throw new Error('Invalid stale object from previous Wasm instance');
            }
            let ret;
            __wbg_call_guard();
            ret = wasm.contentsanswer_json(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            __wbg_call_guard();
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * @returns {Uint8Array}
     */
    take_bytes() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.contentsanswer_take_bytes(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * @returns {Float64Array}
     */
    take_numbers() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.contentsanswer_take_numbers(this.__wbg_ptr);
        var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v1;
    }
}
if (Symbol.dispose) ContentsAnswer.prototype[Symbol.dispose] = ContentsAnswer.prototype.free;

/**
 * One subblock of a CZI plane; see `scientific_image_decoders::CziTile`.
 */
export class CziTile {
    static __wrap(ptr) {
        const obj = Object.create(CziTile.prototype);
        obj.__wbg_ptr = ptr;
        Object.defineProperty(obj, '__wbg_inst', { value: __wbg_instance_id, writable: true });

        CziTileFinalization.register(obj, { ptr, instance: __wbg_instance_id }, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        CziTileFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        __wbg_call_guard();
        if (this.__wbg_inst === __wbg_instance_id) wasm.__wbg_czitile_free(ptr, 0);

    }
    /**
     * @returns {number}
     */
    get bytes_per_sample() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.czitile_bytes_per_sample(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get channels() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.czitile_channels(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {boolean}
     */
    get complete() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.czitile_complete(this.__wbg_ptr);
        return ret !== 0;
    }
    /**
     * @returns {number}
     */
    get height() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.czitile_height(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get max() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.czitile_max(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {number}
     */
    get min() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.czitile_min(this.__wbg_ptr);
        return ret;
    }
    /**
     * The samples, little-endian. A one-shot move.
     * @returns {Uint8Array}
     */
    take_bytes() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.czitile_take_bytes(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * @returns {number}
     */
    get width() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.czitile_width(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get x() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.czitile_x(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get y() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.czitile_y(this.__wbg_ptr);
        return ret >>> 0;
    }
}
if (Symbol.dispose) CziTile.prototype[Symbol.dispose] = CziTile.prototype.free;

export class DecodedArray {
    static __wrap(ptr) {
        const obj = Object.create(DecodedArray.prototype);
        obj.__wbg_ptr = ptr;
        Object.defineProperty(obj, '__wbg_inst', { value: __wbg_instance_id, writable: true });

        DecodedArrayFinalization.register(obj, { ptr, instance: __wbg_instance_id }, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        DecodedArrayFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        __wbg_call_guard();
        if (this.__wbg_inst === __wbg_instance_id) wasm.__wbg_decodedarray_free(ptr, 0);

    }
    /**
     * @returns {number}
     */
    get bits_per_sample() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.decodedarray_bits_per_sample(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {boolean}
     */
    get can_reuse_source() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.decodedarray_can_reuse_source(this.__wbg_ptr);
        return ret !== 0;
    }
    /**
     * @returns {number}
     */
    get channels() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.decodedarray_channels(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * Consume the decoded carrier while copying it directly into a
     * JavaScript-owned buffer. Unlike returning `Vec<T>`, wasm-bindgen does
     * not allocate a second JS typed array here; callers can reuse the source
     * ArrayBuffer that was already transferred into the decode worker.
     * @param {Float32Array} target
     */
    copy_data_as_f32_into(target) {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.decodedarray_copy_data_as_f32_into(this.__wbg_ptr, target);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * @param {Uint16Array} target
     */
    copy_data_as_u16_into(target) {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.decodedarray_copy_data_as_u16_into(this.__wbg_ptr, target);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * @param {Uint8Array} target
     */
    copy_data_as_u8_into(target) {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.decodedarray_copy_data_as_u8_into(this.__wbg_ptr, target);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * @returns {number}
     */
    get data_len() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.decodedarray_data_len(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get data_max() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.decodedarray_data_max(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {number}
     */
    get data_min() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.decodedarray_data_min(this.__wbg_ptr);
        return ret;
    }
    discard_data() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        __wbg_call_guard();
        wasm.decodedarray_discard_data(this.__wbg_ptr);
    }
    /**
     * @returns {string}
     */
    get format_label() {
        let deferred1_0;
        let deferred1_1;
        try {
            if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
                throw new Error('Invalid stale object from previous Wasm instance');
            }
            let ret;
            __wbg_call_guard();
            ret = wasm.decodedarray_format_label(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            __wbg_call_guard();
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * Whether `take_exact_f64` holds samples float32 would round.
     * @returns {boolean}
     */
    get has_exact() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.decodedarray_has_exact(this.__wbg_ptr);
        return ret !== 0;
    }
    /**
     * @returns {number}
     */
    get height() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.decodedarray_height(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {string}
     */
    get metadata_json() {
        let deferred1_0;
        let deferred1_1;
        try {
            if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
                throw new Error('Invalid stale object from previous Wasm instance');
            }
            let ret;
            __wbg_call_guard();
            ret = wasm.decodedarray_metadata_json(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            __wbg_call_guard();
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * Hands f32 samples over as the u8 or u16 the file stores when every
     * value allows it; changes `sample_kind`, so call it before reading that.
     * @returns {boolean}
     */
    narrow_integers() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.decodedarray_narrow_integers(this.__wbg_ptr);
        return ret !== 0;
    }
    /**
     * @returns {number}
     */
    get non_finite_count() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.decodedarray_non_finite_count(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {number}
     */
    get sample_format() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.decodedarray_sample_format(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get sample_kind() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.decodedarray_sample_kind(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get source_data_offset() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.decodedarray_source_data_offset(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {string}
     */
    get source_numeric_type() {
        let deferred1_0;
        let deferred1_1;
        try {
            if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
                throw new Error('Invalid stale object from previous Wasm instance');
            }
            let ret;
            __wbg_call_guard();
            ret = wasm.decodedarray_source_numeric_type(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            __wbg_call_guard();
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * @returns {Float32Array}
     */
    take_data_as_f32() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.decodedarray_take_data_as_f32(this.__wbg_ptr);
        if (ret[3]) {
            throw takeFromExternrefTable0(ret[2]);
        }
        var v1 = getArrayF32FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
    /**
     * @returns {Uint16Array}
     */
    take_data_as_u16() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.decodedarray_take_data_as_u16(this.__wbg_ptr);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return takeFromExternrefTable0(ret[0]);
    }
    /**
     * @returns {Uint8Array}
     */
    take_data_as_u8() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.decodedarray_take_data_as_u8(this.__wbg_ptr);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return takeFromExternrefTable0(ret[0]);
    }
    /**
     * The full-precision samples, laid out as the carrier; empty when the
     * carrier is exact or once taken.
     * @returns {Float64Array}
     */
    take_exact_f64() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.decodedarray_take_exact_f64(this.__wbg_ptr);
        var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v1;
    }
    /**
     * @returns {number}
     */
    get type_max() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.decodedarray_type_max(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {number}
     */
    get type_min() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.decodedarray_type_min(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {number}
     */
    get valid_count() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.decodedarray_valid_count(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {number}
     */
    get width() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.decodedarray_width(this.__wbg_ptr);
        return ret >>> 0;
    }
}
if (Symbol.dispose) DecodedArray.prototype[Symbol.dispose] = DecodedArray.prototype.free;

export class DemosaicResult {
    static __wrap(ptr) {
        const obj = Object.create(DemosaicResult.prototype);
        obj.__wbg_ptr = ptr;
        Object.defineProperty(obj, '__wbg_inst', { value: __wbg_instance_id, writable: true });

        DemosaicResultFinalization.register(obj, { ptr, instance: __wbg_instance_id }, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        DemosaicResultFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        __wbg_call_guard();
        if (this.__wbg_inst === __wbg_instance_id) wasm.__wbg_demosaicresult_free(ptr, 0);

    }
    /**
     * @returns {number}
     */
    get channels() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.demosaicresult_channels(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get gain_b() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.demosaicresult_gain_b(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {number}
     */
    get gain_g() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.demosaicresult_gain_g(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {number}
     */
    get gain_r() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.demosaicresult_gain_r(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {number}
     */
    get height() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.demosaicresult_height(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {Float32Array}
     */
    take_data() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.demosaicresult_take_data(this.__wbg_ptr);
        var v1 = getArrayF32FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
    /**
     * @returns {number}
     */
    get width() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.demosaicresult_width(this.__wbg_ptr);
        return ret >>> 0;
    }
}
if (Symbol.dispose) DemosaicResult.prototype[Symbol.dispose] = DemosaicResult.prototype.free;

/**
 * A JPEG 2000 frame of a DICOM file to decode in several workers; see
 * `core::dicom_jpeg2000_frame`.
 */
export class DicomJpeg2000Frame {
    static __wrap(ptr) {
        const obj = Object.create(DicomJpeg2000Frame.prototype);
        obj.__wbg_ptr = ptr;
        Object.defineProperty(obj, '__wbg_inst', { value: __wbg_instance_id, writable: true });

        DicomJpeg2000FrameFinalization.register(obj, { ptr, instance: __wbg_instance_id }, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        DicomJpeg2000FrameFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        __wbg_call_guard();
        if (this.__wbg_inst === __wbg_instance_id) wasm.__wbg_dicomjpeg2000frame_free(ptr, 0);

    }
    /**
     * One-shot.
     * @returns {Uint8Array}
     */
    take_codestream() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.dicomjpeg2000frame_take_codestream(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * The file up to its Pixel Data. One-shot.
     * @returns {Uint8Array}
     */
    take_header() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.dicomjpeg2000frame_take_header(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
}
if (Symbol.dispose) DicomJpeg2000Frame.prototype[Symbol.dispose] = DicomJpeg2000Frame.prototype.free;

/**
 * One RGBA `compositePrepared` call: the canvas accumulates layer by layer.
 */
export class ExactRgbaComposite {
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        ExactRgbaCompositeFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        __wbg_call_guard();
        if (this.__wbg_inst === __wbg_instance_id) wasm.__wbg_exactrgbacomposite_free(ptr, 0);

    }
    /**
     * `add_blended_u8` for a float layer.
     *
     * # Errors
     *
     * Fails when the layer's length does not match `width` × `height` × 4.
     * @param {Float32Array | number[]} source
     * @param {number} width
     * @param {number} height
     * @param {number} offset_x
     * @param {number} offset_y
     * @param {number} mode
     * @param {number} opacity
     * @param {number} value_scale
     * @param {number} alpha_divisor
     * @param {boolean} clipped
     */
    add_blended_f32(source, width, height, offset_x, offset_y, mode, opacity, value_scale, alpha_divisor, clipped) {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        const val2 = +width;
        const val3 = +height;
        const val4 = +offset_x;
        const val5 = +offset_y;
        const val6 = +mode;
        const val7 = +opacity;
        const val8 = +value_scale;
        const val9 = +alpha_divisor;
        const val10 = +clipped;
        const ptr0 = passArrayF32ToWasm0(source, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        let ret;
        __wbg_call_guard();
        ret = wasm.exactrgbacomposite_add_blended_f32(this.__wbg_ptr, ptr0, len0, val2, val3, val4, val5, val6, val7, val8, val9, val10);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * `add_blended_u8` for a 16-bit layer.
     *
     * # Errors
     *
     * Fails when the layer's length does not match `width` × `height` × 4.
     * @param {Uint16Array | number[]} source
     * @param {number} width
     * @param {number} height
     * @param {number} offset_x
     * @param {number} offset_y
     * @param {number} mode
     * @param {number} opacity
     * @param {number} value_scale
     * @param {number} alpha_divisor
     * @param {boolean} clipped
     */
    add_blended_u16(source, width, height, offset_x, offset_y, mode, opacity, value_scale, alpha_divisor, clipped) {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        const val2 = +width;
        const val3 = +height;
        const val4 = +offset_x;
        const val5 = +offset_y;
        const val6 = +mode;
        const val7 = +opacity;
        const val8 = +value_scale;
        const val9 = +alpha_divisor;
        const val10 = +clipped;
        const ptr0 = passArray16ToWasm0(source, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        let ret;
        __wbg_call_guard();
        ret = wasm.exactrgbacomposite_add_blended_u16(this.__wbg_ptr, ptr0, len0, val2, val3, val4, val5, val6, val7, val8, val9, val10);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * Blend an 8-bit layer that has a mask, a clipping base or a place of its own.
     *
     * # Errors
     *
     * Fails when the layer's length does not match `width` × `height` × 4.
     * @param {Uint8Array | number[]} source
     * @param {number} width
     * @param {number} height
     * @param {number} offset_x
     * @param {number} offset_y
     * @param {number} mode
     * @param {number} opacity
     * @param {number} value_scale
     * @param {number} alpha_divisor
     * @param {boolean} clipped
     */
    add_blended_u8(source, width, height, offset_x, offset_y, mode, opacity, value_scale, alpha_divisor, clipped) {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        const val2 = +width;
        const val3 = +height;
        const val4 = +offset_x;
        const val5 = +offset_y;
        const val6 = +mode;
        const val7 = +opacity;
        const val8 = +value_scale;
        const val9 = +alpha_divisor;
        const val10 = +clipped;
        const ptr0 = passArray8ToWasm0(source, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        let ret;
        __wbg_call_guard();
        ret = wasm.exactrgbacomposite_add_blended_u8(this.__wbg_ptr, ptr0, len0, val2, val3, val4, val5, val6, val7, val8, val9, val10);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * `add_document_u8` for a float layer.
     *
     * # Errors
     *
     * Fails unless the layer is canvas-sized RGBA.
     * @param {Float32Array | number[]} source
     * @param {number} mode
     * @param {number} opacity
     * @param {number} maximum
     * @param {number} value_scale
     */
    add_document_f32(source, mode, opacity, maximum, value_scale) {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        const val2 = +mode;
        const val3 = +opacity;
        const val4 = +maximum;
        const val5 = +value_scale;
        const ptr0 = passArrayF32ToWasm0(source, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        let ret;
        __wbg_call_guard();
        ret = wasm.exactrgbacomposite_add_document_f32(this.__wbg_ptr, ptr0, len0, val2, val3, val4, val5);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * `add_document_u8` for a 16-bit layer.
     *
     * # Errors
     *
     * Fails unless the layer is canvas-sized RGBA.
     * @param {Uint16Array | number[]} source
     * @param {number} mode
     * @param {number} opacity
     * @param {number} maximum
     * @param {number} value_scale
     */
    add_document_u16(source, mode, opacity, maximum, value_scale) {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        const val2 = +mode;
        const val3 = +opacity;
        const val4 = +maximum;
        const val5 = +value_scale;
        const ptr0 = passArray16ToWasm0(source, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        let ret;
        __wbg_call_guard();
        ret = wasm.exactrgbacomposite_add_document_u16(this.__wbg_ptr, ptr0, len0, val2, val3, val4, val5);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * Composite a canvas-sized 8-bit layer with `compositeDocumentLayerFast`.
     * Modes: 0 normal, 1 multiply, 2 screen, 3 overlay, 4 darken, 5 lighten,
     * 6 difference, 7 exclusion.
     *
     * # Errors
     *
     * Fails unless the layer is canvas-sized RGBA.
     * @param {Uint8Array | number[]} source
     * @param {number} mode
     * @param {number} opacity
     * @param {number} maximum
     * @param {number} value_scale
     */
    add_document_u8(source, mode, opacity, maximum, value_scale) {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        const val2 = +mode;
        const val3 = +opacity;
        const val4 = +maximum;
        const val5 = +value_scale;
        const ptr0 = passArray8ToWasm0(source, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        let ret;
        __wbg_call_guard();
        ret = wasm.exactrgbacomposite_add_document_u8(this.__wbg_ptr, ptr0, len0, val2, val3, val4, val5);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * Composite a 4-channel float layer with `compositeNormalLayerFast`.
     *
     * # Errors
     *
     * Fails when the layer's length does not match `width` × `height` × 4.
     * @param {Float32Array | number[]} source
     * @param {number} width
     * @param {number} height
     * @param {number} offset_x
     * @param {number} offset_y
     * @param {number} opacity
     * @param {number} value_scale
     * @param {number} alpha_divisor
     */
    add_normal_f32(source, width, height, offset_x, offset_y, opacity, value_scale, alpha_divisor) {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        const val2 = +width;
        const val3 = +height;
        const val4 = +offset_x;
        const val5 = +offset_y;
        const val6 = +opacity;
        const val7 = +value_scale;
        const val8 = +alpha_divisor;
        const ptr0 = passArrayF32ToWasm0(source, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        let ret;
        __wbg_call_guard();
        ret = wasm.exactrgbacomposite_add_normal_f32(this.__wbg_ptr, ptr0, len0, val2, val3, val4, val5, val6, val7, val8);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * Composite a 4-channel 16-bit layer with `compositeNormalLayerFast`.
     *
     * # Errors
     *
     * Fails when the layer's length does not match `width` × `height` × 4.
     * @param {Uint16Array | number[]} source
     * @param {number} width
     * @param {number} height
     * @param {number} offset_x
     * @param {number} offset_y
     * @param {number} opacity
     * @param {number} value_scale
     * @param {number} alpha_divisor
     */
    add_normal_u16(source, width, height, offset_x, offset_y, opacity, value_scale, alpha_divisor) {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        const val2 = +width;
        const val3 = +height;
        const val4 = +offset_x;
        const val5 = +offset_y;
        const val6 = +opacity;
        const val7 = +value_scale;
        const val8 = +alpha_divisor;
        const ptr0 = passArray16ToWasm0(source, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        let ret;
        __wbg_call_guard();
        ret = wasm.exactrgbacomposite_add_normal_u16(this.__wbg_ptr, ptr0, len0, val2, val3, val4, val5, val6, val7, val8);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * Composite a 4-channel 8-bit layer with `compositeNormalLayerFast`.
     *
     * # Errors
     *
     * Fails when the layer's length does not match `width` × `height` × 4.
     * @param {Uint8Array | number[]} source
     * @param {number} width
     * @param {number} height
     * @param {number} offset_x
     * @param {number} offset_y
     * @param {number} opacity
     * @param {number} value_scale
     * @param {number} alpha_divisor
     */
    add_normal_u8(source, width, height, offset_x, offset_y, opacity, value_scale, alpha_divisor) {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        const val2 = +width;
        const val3 = +height;
        const val4 = +offset_x;
        const val5 = +offset_y;
        const val6 = +opacity;
        const val7 = +value_scale;
        const val8 = +alpha_divisor;
        const ptr0 = passArray8ToWasm0(source, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        let ret;
        __wbg_call_guard();
        ret = wasm.exactrgbacomposite_add_normal_u8(this.__wbg_ptr, ptr0, len0, val2, val3, val4, val5, val6, val7, val8);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * A hue/saturation adjustment; see `Hue::read` for the parameter layout.
     *
     * # Errors
     *
     * Fails when `parameters` is malformed.
     * @param {Float64Array | number[]} parameters
     * @param {number} opacity
     * @param {boolean} clipped
     */
    apply_hue(parameters, opacity, clipped) {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        const val2 = +opacity;
        const val3 = +clipped;
        const ptr0 = passArrayF64ToWasm0(parameters, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        let ret;
        __wbg_call_guard();
        ret = wasm.exactrgbacomposite_apply_hue(this.__wbg_ptr, ptr0, len0, val2, val3);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * A per-channel adjustment: tables for red, green and blue of one length.
     *
     * # Errors
     *
     * Fails unless `tables` holds three tables.
     * @param {Float32Array | number[]} tables
     * @param {number} opacity
     * @param {boolean} clipped
     */
    apply_lut(tables, opacity, clipped) {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        const val2 = +opacity;
        const val3 = +clipped;
        const ptr0 = passArrayF32ToWasm0(tables, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        let ret;
        __wbg_call_guard();
        ret = wasm.exactrgbacomposite_apply_lut(this.__wbg_ptr, ptr0, len0, val2, val3);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * No clipping base (the next layer is not clipped).
     */
    clear_clip() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        __wbg_call_guard();
        wasm.exactrgbacomposite_clear_clip(this.__wbg_ptr);
    }
    /**
     * The next layers have no mask.
     */
    clear_mask() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        __wbg_call_guard();
        wasm.exactrgbacomposite_clear_mask(this.__wbg_ptr);
    }
    /**
     * Make a float layer's alpha the clipping base.
     *
     * # Errors
     *
     * Fails when the layer's length does not match `width` × `height` × 4.
     * @param {Float32Array | number[]} source
     * @param {number} width
     * @param {number} height
     * @param {number} offset_x
     * @param {number} offset_y
     * @param {number} coverage
     * @param {number} alpha_divisor
     */
    clip_to_f32(source, width, height, offset_x, offset_y, coverage, alpha_divisor) {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        const val2 = +width;
        const val3 = +height;
        const val4 = +offset_x;
        const val5 = +offset_y;
        const val6 = +coverage;
        const val7 = +alpha_divisor;
        const ptr0 = passArrayF32ToWasm0(source, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        let ret;
        __wbg_call_guard();
        ret = wasm.exactrgbacomposite_clip_to_f32(this.__wbg_ptr, ptr0, len0, val2, val3, val4, val5, val6, val7);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * Make an 8-bit layer's alpha the clipping base.
     *
     * # Errors
     *
     * Fails when the layer's length does not match `width` × `height` × 4.
     * @param {Uint8Array | number[]} source
     * @param {number} width
     * @param {number} height
     * @param {number} offset_x
     * @param {number} offset_y
     * @param {number} coverage
     * @param {number} alpha_divisor
     */
    clip_to_u8(source, width, height, offset_x, offset_y, coverage, alpha_divisor) {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        const val2 = +width;
        const val3 = +height;
        const val4 = +offset_x;
        const val5 = +offset_y;
        const val6 = +coverage;
        const val7 = +alpha_divisor;
        const ptr0 = passArray8ToWasm0(source, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        let ret;
        __wbg_call_guard();
        ret = wasm.exactrgbacomposite_clip_to_u8(this.__wbg_ptr, ptr0, len0, val2, val3, val4, val5, val6, val7);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * @returns {number}
     */
    get covered_count() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.exactrgbacomposite_covered_count(this.__wbg_ptr);
        return ret;
    }
    /**
     * The end of `compositePrepared`: alpha in the type range, and statistics.
     */
    finish() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        __wbg_call_guard();
        wasm.exactrgbacomposite_finish(this.__wbg_ptr);
    }
    /**
     * Whether there is a clipping base (`clipSurface` for a clipped layer).
     * @returns {boolean}
     */
    has_clip() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.exactrgbacomposite_has_clip(this.__wbg_ptr);
        return ret !== 0;
    }
    /**
     * @returns {number}
     */
    get max() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.exactrgbacomposite_max(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {number}
     */
    get min() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.exactrgbacomposite_min(this.__wbg_ptr);
        return ret;
    }
    /**
     * A transparent `width` × `height` canvas; `type_max` is the output type maximum.
     *
     * # Errors
     *
     * Fails when the canvas size overflows.
     * @param {number} width
     * @param {number} height
     * @param {number} type_max
     */
    constructor(width, height, type_max) {
        let ret;
        __wbg_call_guard();
        ret = wasm.exactrgbacomposite_new(width, height, type_max);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        this.__wbg_ptr = ret[0];
        Object.defineProperty(this, '__wbg_inst', { value: __wbg_instance_id, writable: true });
        ExactRgbaCompositeFinalization.register(this, { ptr: ret[0], instance: __wbg_instance_id }, this);
        return this;
    }
    /**
     * `compositingFlags` for the next blended layers; without flags the tables
     * may be empty.
     *
     * # Errors
     *
     * Fails when the flags need tables that are not there.
     * @param {number} flags
     * @param {Float64Array | number[]} decode
     * @param {Float64Array | number[]} encode
     */
    set_compositing(flags, decode, encode) {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        const val3 = +flags;
        let ptr0, len0, ptr1, len1;
        try {
            ptr0 = passArrayF64ToWasm0(decode, wasm.__wbindgen_malloc);
            len0 = WASM_VECTOR_LEN;
            ptr1 = passArrayF64ToWasm0(encode, wasm.__wbindgen_malloc);
            len1 = WASM_VECTOR_LEN;
        } catch (e) {
            if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 8, 8); }
            if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 8, 8); }
            throw e;
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.exactrgbacomposite_set_compositing(this.__wbg_ptr, val3, ptr0, len0, ptr1, len1);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * The mask for the next layer or adjustment, until `clear_mask`. Its first
     * channel counts.
     *
     * # Errors
     *
     * Fails when the mask is shorter than its size says.
     * @param {Uint8Array | number[]} data
     * @param {number} width
     * @param {number} height
     * @param {number} channels
     * @param {number} type_max
     * @param {number} offset_x
     * @param {number} offset_y
     * @param {boolean} invert
     */
    set_mask(data, width, height, channels, type_max, offset_x, offset_y, invert) {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        const val2 = +width;
        const val3 = +height;
        const val4 = +channels;
        const val5 = +type_max;
        const val6 = +offset_x;
        const val7 = +offset_y;
        const val8 = +invert;
        const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        let ret;
        __wbg_call_guard();
        ret = wasm.exactrgbacomposite_set_mask(this.__wbg_ptr, ptr0, len0, val2, val3, val4, val5, val6, val7, val8);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * The composite's samples (moved out; call once, after `finish`).
     * @returns {Float32Array}
     */
    take_data() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.exactrgbacomposite_take_data(this.__wbg_ptr);
        var v1 = getArrayF32FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
}
if (Symbol.dispose) ExactRgbaComposite.prototype[Symbol.dispose] = ExactRgbaComposite.prototype.free;

export class ExrResult {
    static __wrap(ptr) {
        const obj = Object.create(ExrResult.prototype);
        obj.__wbg_ptr = ptr;
        Object.defineProperty(obj, '__wbg_inst', { value: __wbg_instance_id, writable: true });

        ExrResultFinalization.register(obj, { ptr, instance: __wbg_instance_id }, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        ExrResultFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        __wbg_call_guard();
        if (this.__wbg_inst === __wbg_instance_id) wasm.__wbg_exrresult_free(ptr, 0);

    }
    /**
     * @returns {string}
     */
    get all_tags_json() {
        let deferred1_0;
        let deferred1_1;
        try {
            if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
                throw new Error('Invalid stale object from previous Wasm instance');
            }
            let ret;
            __wbg_call_guard();
            ret = wasm.exrresult_all_tags_json(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            __wbg_call_guard();
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * @returns {string}
     */
    get channel_names_csv() {
        let deferred1_0;
        let deferred1_1;
        try {
            if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
                throw new Error('Invalid stale object from previous Wasm instance');
            }
            let ret;
            __wbg_call_guard();
            ret = wasm.exrresult_channel_names_csv(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            __wbg_call_guard();
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * @returns {number}
     */
    get channels() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.exrresult_channels(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get data_max() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.exrresult_data_max(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {number}
     */
    get data_min() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.exrresult_data_min(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {number}
     */
    get data_type() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.exrresult_data_type(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {string}
     */
    get displayed_channels_csv() {
        let deferred1_0;
        let deferred1_1;
        try {
            if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
                throw new Error('Invalid stale object from previous Wasm instance');
            }
            let ret;
            __wbg_call_guard();
            ret = wasm.exrresult_displayed_channels_csv(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            __wbg_call_guard();
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * @returns {number}
     */
    get format() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.exrresult_format(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get height() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.exrresult_height(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * The module's memory, which `pack_pixels` points into.
     * @returns {any}
     */
    get memory() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.exrresult_memory(this.__wbg_ptr);
        return ret;
    }
    /**
     * The "Channels" selector in the plane-navigation `selectors` /
     * `selectedIndices` shape, plus the shown group's `channelGroup` label.
     * @returns {string}
     */
    get metadata_json() {
        let deferred1_0;
        let deferred1_1;
        try {
            if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
                throw new Error('Invalid stale object from previous Wasm instance');
            }
            let ret;
            __wbg_call_guard();
            ret = wasm.exrresult_metadata_json(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            __wbg_call_guard();
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * Interleave `count` pixels from `first_pixel` of a planar result
     * (`decode_exr_planar_fast`) and return where they start in `memory`.
     * The caller must copy them out before any other call into the module.
     * @param {number} first_pixel
     * @param {number} count
     * @returns {number}
     */
    pack_pixels(first_pixel, count) {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.exrresult_pack_pixels(this.__wbg_ptr, first_pixel, count);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return ret[0] >>> 0;
    }
    /**
     * Whether `pack_pixels` serves this result (`decode_exr_planar_fast` of a
     * multi-channel image); otherwise `take_data_as_f32` holds the samples.
     * @returns {boolean}
     */
    get planar() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.exrresult_planar(this.__wbg_ptr);
        return ret !== 0;
    }
    /**
     * @returns {Float32Array}
     */
    take_data_as_f32() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.exrresult_take_data_as_f32(this.__wbg_ptr);
        var v1 = getArrayF32FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
    /**
     * The exact samples of an integer image with values an f32 rounds;
     * empty otherwise.
     * @returns {Uint32Array}
     */
    take_exact_u32() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.exrresult_take_exact_u32(this.__wbg_ptr);
        var v1 = getArrayU32FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
    /**
     * @returns {number}
     */
    get timing_pack_ms() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.exrresult_timing_pack_ms(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {number}
     */
    get timing_read_ms() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.exrresult_timing_read_ms(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {number}
     */
    get timing_total_ms() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.exrresult_timing_total_ms(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {number}
     */
    get width() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.exrresult_width(this.__wbg_ptr);
        return ret >>> 0;
    }
}
if (Symbol.dispose) ExrResult.prototype[Symbol.dispose] = ExrResult.prototype.free;

/**
 * Metadata plus the independently compressed scanline blocks for the common
 * single-channel Float32 ZIP16 EXR layout. `None` means the caller must use
 * the full compatibility decoder.
 */
export class ExrZipPlanJs {
    static __wrap(ptr) {
        const obj = Object.create(ExrZipPlanJs.prototype);
        obj.__wbg_ptr = ptr;
        Object.defineProperty(obj, '__wbg_inst', { value: __wbg_instance_id, writable: true });

        ExrZipPlanJsFinalization.register(obj, { ptr, instance: __wbg_instance_id }, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        ExrZipPlanJsFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        __wbg_call_guard();
        if (this.__wbg_inst === __wbg_instance_id) wasm.__wbg_exrzipplanjs_free(ptr, 0);

    }
    /**
     * @returns {string}
     */
    get all_tags_json() {
        let deferred1_0;
        let deferred1_1;
        try {
            if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
                throw new Error('Invalid stale object from previous Wasm instance');
            }
            let ret;
            __wbg_call_guard();
            ret = wasm.exrzipplanjs_all_tags_json(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            __wbg_call_guard();
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * Blocks side by side: 1, or the tiles in a row of tiles.
     * @returns {number}
     */
    get blocks_across() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.exrzipplanjs_blocks_across(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * Each channel's pixel type: 0 u32, 1 half, 2 float.
     * @returns {Uint32Array}
     */
    get channel_kinds() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.exrzipplanjs_channel_kinds(this.__wbg_ptr);
        var v1 = getArrayU32FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
    /**
     * @returns {string}
     */
    get channel_name() {
        let deferred1_0;
        let deferred1_1;
        try {
            if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
                throw new Error('Invalid stale object from previous Wasm instance');
            }
            let ret;
            __wbg_call_guard();
            ret = wasm.exrzipplanjs_channel_name(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            __wbg_call_guard();
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * Every channel, in the file's (block) order.
     * @returns {string[]}
     */
    get channel_names() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.exrzipplanjs_channel_names(this.__wbg_ptr);
        var v1 = getArrayJsValueFromWasm0(ret[0], ret[1]);
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
    /**
     * The OpenEXR compression id of the blocks. ZIP16 (3) scanline blocks,
     * which come without a header, go to `decode_exr_zip_f32_blocks_*`, all
     * others to `decode_exr_blocks_selected` with `take_header`.
     * @returns {number}
     */
    get compression() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.exrzipplanjs_compression(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {Uint32Array}
     */
    get counts() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.exrzipplanjs_counts(this.__wbg_ptr);
        var v1 = getArrayU32FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
    /**
     * @returns {number}
     */
    get data_y() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.exrzipplanjs_data_y(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {string[]}
     */
    get displayed_names() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.exrzipplanjs_displayed_names(this.__wbg_ptr);
        var v1 = getArrayJsValueFromWasm0(ret[0], ret[1]);
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
    /**
     * @returns {number}
     */
    get height() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.exrzipplanjs_height(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get lines_per_block() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.exrzipplanjs_lines_per_block(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * As `ExrResult.metadata_json`.
     * @returns {string}
     */
    get metadata_json() {
        let deferred1_0;
        let deferred1_1;
        try {
            if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
                throw new Error('Invalid stale object from previous Wasm instance');
            }
            let ret;
            __wbg_call_guard();
            ret = wasm.exrzipplanjs_metadata_json(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            __wbg_call_guard();
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * Each block's start in the planned file.
     * @returns {Uint32Array}
     */
    get offsets() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.exrzipplanjs_offsets(this.__wbg_ptr);
        var v1 = getArrayU32FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
    /**
     * The displayed channels as indices into `channel_names` (-1: shown as 1.0).
     * @returns {Int32Array}
     */
    get selection() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.exrzipplanjs_selection(this.__wbg_ptr);
        var v1 = getArrayI32FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
    /**
     * The shown part's header bytes, empty for ZIP16 scanlines.
     * @returns {Uint8Array}
     */
    take_header() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.exrzipplanjs_take_header(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * @returns {number}
     */
    get width() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.exrzipplanjs_width(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {Int32Array}
     */
    get y_coordinates() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.exrzipplanjs_y_coordinates(this.__wbg_ptr);
        var v1 = getArrayI32FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
}
if (Symbol.dispose) ExrZipPlanJs.prototype[Symbol.dispose] = ExrZipPlanJs.prototype.free;

/**
 * f32 samples and their finite min/max: displayed EXR ZIP16 channels, or a
 * converted TIFF strip range.
 */
export class F32RangeResult {
    static __wrap(ptr) {
        const obj = Object.create(F32RangeResult.prototype);
        obj.__wbg_ptr = ptr;
        Object.defineProperty(obj, '__wbg_inst', { value: __wbg_instance_id, writable: true });

        F32RangeResultFinalization.register(obj, { ptr, instance: __wbg_instance_id }, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        F32RangeResultFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        __wbg_call_guard();
        if (this.__wbg_inst === __wbg_instance_id) wasm.__wbg_f32rangeresult_free(ptr, 0);

    }
    /**
     * Moves the samples into the start of a JavaScript-owned array instead
     * of allocating a new one, so a worker can assemble its range in place.
     *
     * # Errors
     *
     * The target is shorter than the samples.
     * @param {Float32Array} target
     * @returns {number}
     */
    copy_data_into(target) {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.f32rangeresult_copy_data_into(this.__wbg_ptr, target);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return ret[0] >>> 0;
    }
    /**
     * Whether `take_exact_bytes` holds the range's stored samples.
     * @returns {boolean}
     */
    get has_exact() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.f32rangeresult_has_exact(this.__wbg_ptr);
        return ret !== 0;
    }
    /**
     * @returns {number}
     */
    get max() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.f32rangeresult_max(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {number}
     */
    get min() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.f32rangeresult_min(this.__wbg_ptr);
        return ret;
    }
    /**
     * The samples; moved out, so a second call returns an empty array.
     * @returns {Float32Array}
     */
    take_data() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.f32rangeresult_take_data(this.__wbg_ptr);
        var v1 = getArrayF32FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
    /**
     * The stored little-endian int32, uint32 or float64 samples, in the
     * layout of `take_data`, when f32 rounds one of them; empty otherwise.
     * @returns {Uint8Array}
     */
    take_exact_bytes() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.f32rangeresult_take_exact_bytes(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
}
if (Symbol.dispose) F32RangeResult.prototype[Symbol.dispose] = F32RangeResult.prototype.free;

export class HdrResult {
    static __wrap(ptr) {
        const obj = Object.create(HdrResult.prototype);
        obj.__wbg_ptr = ptr;
        Object.defineProperty(obj, '__wbg_inst', { value: __wbg_instance_id, writable: true });

        HdrResultFinalization.register(obj, { ptr, instance: __wbg_instance_id }, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        HdrResultFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        __wbg_call_guard();
        if (this.__wbg_inst === __wbg_instance_id) wasm.__wbg_hdrresult_free(ptr, 0);

    }
    /**
     * @returns {string}
     */
    get all_tags_json() {
        let deferred1_0;
        let deferred1_1;
        try {
            if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
                throw new Error('Invalid stale object from previous Wasm instance');
            }
            let ret;
            __wbg_call_guard();
            ret = wasm.hdrresult_all_tags_json(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            __wbg_call_guard();
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * @returns {number}
     */
    get channels() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.hdrresult_channels(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {Float32Array}
     */
    take_data_as_f32() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.hdrresult_take_data_as_f32(this.__wbg_ptr);
        var v1 = getArrayF32FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
    /**
     * @returns {Float64Array}
     */
    take_metadata_as_f64() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.hdrresult_take_metadata_as_f64(this.__wbg_ptr);
        var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v1;
    }
}
if (Symbol.dispose) HdrResult.prototype[Symbol.dispose] = HdrResult.prototype.free;

/**
 * Scanline offsets of an HDR file, for the parallel decode.
 */
export class HdrScanlinePlanJs {
    static __wrap(ptr) {
        const obj = Object.create(HdrScanlinePlanJs.prototype);
        obj.__wbg_ptr = ptr;
        Object.defineProperty(obj, '__wbg_inst', { value: __wbg_instance_id, writable: true });

        HdrScanlinePlanJsFinalization.register(obj, { ptr, instance: __wbg_instance_id }, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        HdrScanlinePlanJsFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        __wbg_call_guard();
        if (this.__wbg_inst === __wbg_instance_id) wasm.__wbg_hdrscanlineplanjs_free(ptr, 0);

    }
    /**
     * @returns {string}
     */
    get all_tags_json() {
        let deferred1_0;
        let deferred1_1;
        try {
            if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
                throw new Error('Invalid stale object from previous Wasm instance');
            }
            let ret;
            __wbg_call_guard();
            ret = wasm.hdrscanlineplanjs_all_tags_json(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            __wbg_call_guard();
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * @returns {number}
     */
    get exposure() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.hdrscanlineplanjs_exposure(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {number}
     */
    get gamma() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.hdrscanlineplanjs_gamma(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {number}
     */
    get height() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.hdrscanlineplanjs_height(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * `height + 1` scanline start offsets (the last is the end).
     * @returns {Float64Array}
     */
    get offsets() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.hdrscanlineplanjs_offsets(this.__wbg_ptr);
        var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v1;
    }
    /**
     * @returns {number}
     */
    get width() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.hdrscanlineplanjs_width(this.__wbg_ptr);
        return ret >>> 0;
    }
}
if (Symbol.dispose) HdrScanlinePlanJs.prototype[Symbol.dispose] = HdrScanlinePlanJs.prototype.free;

/**
 * A 256-bin histogram of a scalar plane. Small enough that getters clone
 * rather than following the one-shot `take_*` convention used for
 * full-resolution rasters.
 */
export class HistogramResult {
    static __wrap(ptr) {
        const obj = Object.create(HistogramResult.prototype);
        obj.__wbg_ptr = ptr;
        Object.defineProperty(obj, '__wbg_inst', { value: __wbg_instance_id, writable: true });

        HistogramResultFinalization.register(obj, { ptr, instance: __wbg_instance_id }, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        HistogramResultFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        __wbg_call_guard();
        if (this.__wbg_inst === __wbg_instance_id) wasm.__wbg_histogramresult_free(ptr, 0);

    }
    /**
     * @returns {Int32Array}
     */
    get counts() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.histogramresult_counts(this.__wbg_ptr);
        var v1 = getArrayI32FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
    /**
     * @returns {number}
     */
    get max() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.histogramresult_max(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {number}
     */
    get min() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.histogramresult_min(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {number}
     */
    get non_finite_count() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.histogramresult_non_finite_count(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get total() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.histogramresult_total(this.__wbg_ptr);
        return ret >>> 0;
    }
}
if (Symbol.dispose) HistogramResult.prototype[Symbol.dispose] = HistogramResult.prototype.free;

/**
 * Result of `compute_image_stats_f32/u8/u16`, ported from
 * `ImageStatsCalculator` in `media/modules/normalization-helper.ts`. Unlike
 * `DecodedArray`, this is small (7 numbers) so it uses plain getters —
 * no one-shot `take_*` contract needed.
 */
export class ImageStats {
    static __wrap(ptr) {
        const obj = Object.create(ImageStats.prototype);
        obj.__wbg_ptr = ptr;
        Object.defineProperty(obj, '__wbg_inst', { value: __wbg_instance_id, writable: true });

        ImageStatsFinalization.register(obj, { ptr, instance: __wbg_instance_id }, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        ImageStatsFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        __wbg_call_guard();
        if (this.__wbg_inst === __wbg_instance_id) wasm.__wbg_imagestats_free(ptr, 0);

    }
    /**
     * @returns {number}
     */
    get max() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.imagestats_max(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {number}
     */
    get mean() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.imagestats_mean(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {number}
     */
    get min() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.imagestats_min(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {number}
     */
    get non_finite_count() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.imagestats_non_finite_count(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {number}
     */
    get std() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.imagestats_std(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {number}
     */
    get total_count() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.imagestats_total_count(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {number}
     */
    get valid_count() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.imagestats_valid_count(this.__wbg_ptr);
        return ret;
    }
}
if (Symbol.dispose) ImageStats.prototype[Symbol.dispose] = ImageStats.prototype.free;

/**
 * A JPEG 2000 file kept in this module's memory while its regions are read.
 */
export class Jpeg2000Source {
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        Jpeg2000SourceFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        __wbg_call_guard();
        if (this.__wbg_inst === __wbg_instance_id) wasm.__wbg_jpeg2000source_free(ptr, 0);

    }
    /**
     * Width, height, and how often the picture can be halved, 0 when it can
     * only be decoded whole.
     * @returns {Uint32Array}
     */
    layout() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.jpeg2000source_layout(this.__wbg_ptr);
        if (ret[3]) {
            throw takeFromExternrefTable0(ret[2]);
        }
        var v1 = getArrayU32FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
    /**
     * @param {Uint8Array | number[]} data
     */
    constructor(data) {
        const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        let ret;
        __wbg_call_guard();
        ret = wasm.jpeg2000source_new(ptr0, len0);
        this.__wbg_ptr = ret;
        Object.defineProperty(this, '__wbg_inst', { value: __wbg_instance_id, writable: true });
        Jpeg2000SourceFinalization.register(this, { ptr: ret, instance: __wbg_instance_id }, this);
        return this;
    }
    /**
     * The samples of a rectangle of the picture halved `reduction` times.
     * @param {number} reduction
     * @param {number} x
     * @param {number} y
     * @param {number} width
     * @param {number} height
     * @param {number | null} [view]
     * @returns {DecodedArray}
     */
    region(reduction, x, y, width, height, view) {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.jpeg2000source_region(this.__wbg_ptr, reduction, x, y, width, height, isLikeNone(view) ? Number.MAX_SAFE_INTEGER : (view) >>> 0);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return DecodedArray.__wrap(ret[0]);
    }
}
if (Symbol.dispose) Jpeg2000Source.prototype[Symbol.dispose] = Jpeg2000Source.prototype.free;

export class JpegResult {
    static __wrap(ptr) {
        const obj = Object.create(JpegResult.prototype);
        obj.__wbg_ptr = ptr;
        Object.defineProperty(obj, '__wbg_inst', { value: __wbg_instance_id, writable: true });

        JpegResultFinalization.register(obj, { ptr, instance: __wbg_instance_id }, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        JpegResultFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        __wbg_call_guard();
        if (this.__wbg_inst === __wbg_instance_id) wasm.__wbg_jpegresult_free(ptr, 0);

    }
    /**
     * @returns {number}
     */
    get channels() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.jpegresult_channels(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get height() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.jpegresult_height(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {Uint8Array}
     */
    take_data_as_u8() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.jpegresult_take_data_as_u8(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * @returns {number}
     */
    get width() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.jpegresult_width(this.__wbg_ptr);
        return ret >>> 0;
    }
}
if (Symbol.dispose) JpegResult.prototype[Symbol.dispose] = JpegResult.prototype.free;

/**
 * Connected-component labelling result.
 *
 * `take_labels_as_i32` follows the same one-shot convention as
 * `DecodedArray`: a full-resolution label image is large, so it is moved out
 * rather than copied, and a second call fails loudly instead of returning an
 * empty array.
 */
export class LabelResult {
    static __wrap(ptr) {
        const obj = Object.create(LabelResult.prototype);
        obj.__wbg_ptr = ptr;
        Object.defineProperty(obj, '__wbg_inst', { value: __wbg_instance_id, writable: true });

        LabelResultFinalization.register(obj, { ptr, instance: __wbg_instance_id }, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        LabelResultFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        __wbg_call_guard();
        if (this.__wbg_inst === __wbg_instance_id) wasm.__wbg_labelresult_free(ptr, 0);

    }
    /**
     * @returns {number}
     */
    get count() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.labelresult_count(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get height() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.labelresult_height(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * Moves the label image out. One-shot; see `DecodedArray::take_data_as_f32`.
     * @returns {Int32Array}
     */
    take_labels_as_i32() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.labelresult_take_labels_as_i32(this.__wbg_ptr);
        if (ret[3]) {
            throw takeFromExternrefTable0(ret[2]);
        }
        var v1 = getArrayI32FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
    /**
     * @returns {number}
     */
    get width() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.labelresult_width(this.__wbg_ptr);
        return ret >>> 0;
    }
}
if (Symbol.dispose) LabelResult.prototype[Symbol.dispose] = LabelResult.prototype.free;

export class LowBitPngJs {
    static __wrap(ptr) {
        const obj = Object.create(LowBitPngJs.prototype);
        obj.__wbg_ptr = ptr;
        Object.defineProperty(obj, '__wbg_inst', { value: __wbg_instance_id, writable: true });

        LowBitPngJsFinalization.register(obj, { ptr, instance: __wbg_instance_id }, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        LowBitPngJsFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        __wbg_call_guard();
        if (this.__wbg_inst === __wbg_instance_id) wasm.__wbg_lowbitpngjs_free(ptr, 0);

    }
    /**
     * @returns {number}
     */
    get bit_depth() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.__wbg_get_lowbitpngjs_bit_depth(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get color_type() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.__wbg_get_lowbitpngjs_color_type(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get height() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.__wbg_get_lowbitpngjs_height(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get rows_present() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.__wbg_get_lowbitpngjs_rows_present(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get width() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.__wbg_get_lowbitpngjs_width(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {Uint8Array}
     */
    take_data() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.lowbitpngjs_take_data(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * @param {number} arg0
     */
    set bit_depth(arg0) {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        __wbg_call_guard();
        wasm.__wbg_set_lowbitpngjs_bit_depth(this.__wbg_ptr, arg0);
    }
    /**
     * @param {number} arg0
     */
    set color_type(arg0) {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        __wbg_call_guard();
        wasm.__wbg_set_lowbitpngjs_color_type(this.__wbg_ptr, arg0);
    }
    /**
     * @param {number} arg0
     */
    set height(arg0) {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        __wbg_call_guard();
        wasm.__wbg_set_lowbitpngjs_height(this.__wbg_ptr, arg0);
    }
    /**
     * @param {number} arg0
     */
    set rows_present(arg0) {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        __wbg_call_guard();
        wasm.__wbg_set_lowbitpngjs_rows_present(this.__wbg_ptr, arg0);
    }
    /**
     * @param {number} arg0
     */
    set width(arg0) {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        __wbg_call_guard();
        wasm.__wbg_set_lowbitpngjs_width(this.__wbg_ptr, arg0);
    }
}
if (Symbol.dispose) LowBitPngJs.prototype[Symbol.dispose] = LowBitPngJs.prototype.free;

/**
 * Persistent NumPy source: index once, inflate the active member once.
 */
export class NumpyDataset {
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        NumpyDatasetFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        __wbg_call_guard();
        if (this.__wbg_inst === __wbg_instance_id) wasm.__wbg_numpydataset_free(ptr, 0);

    }
    /**
     * @param {string} options_json
     * @returns {DecodedArray}
     */
    decode(options_json) {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        const ptr0 = passStringToWasm0(options_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        let ret;
        __wbg_call_guard();
        ret = wasm.numpydataset_decode(this.__wbg_ptr, ptr0, len0);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return DecodedArray.__wrap(ret[0]);
    }
    /**
     * @param {Uint8Array | number[]} data
     */
    constructor(data) {
        const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        let ret;
        __wbg_call_guard();
        ret = wasm.numpydataset_new(ptr0, len0);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        this.__wbg_ptr = ret[0];
        Object.defineProperty(this, '__wbg_inst', { value: __wbg_instance_id, writable: true });
        NumpyDatasetFinalization.register(this, { ptr: ret[0], instance: __wbg_instance_id }, this);
        return this;
    }
}
if (Symbol.dispose) NumpyDataset.prototype[Symbol.dispose] = NumpyDataset.prototype.free;

/**
 * The frames of an animated PNG as whole pictures, see [`core::PngAnimation`].
 */
export class PngFrames {
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        PngFramesFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        __wbg_call_guard();
        if (this.__wbg_inst === __wbg_instance_id) wasm.__wbg_pngframes_free(ptr, 0);

    }
    /**
     * @returns {number}
     */
    get count() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.pngframes_count(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * # Errors
     * Malformed PNGs and those without an animation.
     * @param {Uint8Array | number[]} data
     */
    constructor(data) {
        const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        let ret;
        __wbg_call_guard();
        ret = wasm.pngframes_new(ptr0, len0);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        this.__wbg_ptr = ret[0];
        Object.defineProperty(this, '__wbg_inst', { value: __wbg_instance_id, writable: true });
        PngFramesFinalization.register(this, { ptr: ret[0], instance: __wbg_instance_id }, this);
        return this;
    }
    /**
     * # Errors
     * An index outside the animation, and files damaged before that frame.
     * @param {number} index
     * @returns {PngResult}
     */
    read(index) {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.pngframes_read(this.__wbg_ptr, index);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return PngResult.__wrap(ret[0]);
    }
}
if (Symbol.dispose) PngFrames.prototype[Symbol.dispose] = PngFrames.prototype.free;

export class PngResult {
    static __wrap(ptr) {
        const obj = Object.create(PngResult.prototype);
        obj.__wbg_ptr = ptr;
        Object.defineProperty(obj, '__wbg_inst', { value: __wbg_instance_id, writable: true });

        PngResultFinalization.register(obj, { ptr, instance: __wbg_instance_id }, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        PngResultFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        __wbg_call_guard();
        if (this.__wbg_inst === __wbg_instance_id) wasm.__wbg_pngresult_free(ptr, 0);

    }
    /**
     * @returns {number}
     */
    get bit_depth() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.pngresult_bit_depth(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get channels() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.pngresult_channels(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get color_type() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.pngresult_color_type(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get height() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.pngresult_height(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * Rows the file holds; the others are 0.
     * @returns {number}
     */
    get rows_present() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.pngresult_rows_present(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {Uint16Array}
     */
    take_data_as_u16() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.pngresult_take_data_as_u16(this.__wbg_ptr);
        var v1 = getArrayU16FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 2, 2);
        return v1;
    }
    /**
     * @returns {number}
     */
    get timing_convert_ms() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.pngresult_timing_convert_ms(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {number}
     */
    get timing_decode_ms() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.pngresult_timing_decode_ms(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {number}
     */
    get timing_read_info_ms() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.pngresult_timing_read_info_ms(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {number}
     */
    get timing_total_ms() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.pngresult_timing_total_ms(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {number}
     */
    get width() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.pngresult_width(this.__wbg_ptr);
        return ret >>> 0;
    }
}
if (Symbol.dispose) PngResult.prototype[Symbol.dispose] = PngResult.prototype.free;

/**
 * A PNG decoded to 8-bit RGBA.
 */
export class PngRgba8Js {
    static __wrap(ptr) {
        const obj = Object.create(PngRgba8Js.prototype);
        obj.__wbg_ptr = ptr;
        Object.defineProperty(obj, '__wbg_inst', { value: __wbg_instance_id, writable: true });

        PngRgba8JsFinalization.register(obj, { ptr, instance: __wbg_instance_id }, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        PngRgba8JsFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        __wbg_call_guard();
        if (this.__wbg_inst === __wbg_instance_id) wasm.__wbg_pngrgba8js_free(ptr, 0);

    }
    /**
     * @returns {number}
     */
    get height() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.pngrgba8js_height(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * The RGBA bytes; moved out, so a second call returns an empty array.
     * @returns {Uint8Array}
     */
    take_data() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.pngrgba8js_take_data(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * @returns {number}
     */
    get width() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.pngrgba8js_width(this.__wbg_ptr);
        return ret >>> 0;
    }
}
if (Symbol.dispose) PngRgba8Js.prototype[Symbol.dispose] = PngRgba8Js.prototype.free;

/**
 * One channel of a PSD/PSB's merged image, from `decode_psd_channel`.
 */
export class PsdChannelJs {
    static __wrap(ptr) {
        const obj = Object.create(PsdChannelJs.prototype);
        obj.__wbg_ptr = ptr;
        Object.defineProperty(obj, '__wbg_inst', { value: __wbg_instance_id, writable: true });

        PsdChannelJsFinalization.register(obj, { ptr, instance: __wbg_instance_id }, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        PsdChannelJsFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        __wbg_call_guard();
        if (this.__wbg_inst === __wbg_instance_id) wasm.__wbg_psdchanneljs_free(ptr, 0);

    }
    /**
     * 8, 16 or 32: bytes, little-endian `u16`, or little-endian `f32`.
     * @returns {number}
     */
    get depth() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.psdchanneljs_depth(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {number}
     */
    get height() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.psdchanneljs_height(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * The samples; empty once taken.
     * @returns {Uint8Array}
     */
    take_data() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.psdchanneljs_take_data(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * @returns {number}
     */
    get width() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.psdchanneljs_width(this.__wbg_ptr);
        return ret >>> 0;
    }
}
if (Symbol.dispose) PsdChannelJs.prototype[Symbol.dispose] = PsdChannelJs.prototype.free;

/**
 * The channels stored in a PSD/PSB's merged image, from `psd_channels`.
 */
export class PsdChannelListJs {
    static __wrap(ptr) {
        const obj = Object.create(PsdChannelListJs.prototype);
        obj.__wbg_ptr = ptr;
        Object.defineProperty(obj, '__wbg_inst', { value: __wbg_instance_id, writable: true });

        PsdChannelListJsFinalization.register(obj, { ptr, instance: __wbg_instance_id }, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        PsdChannelListJsFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        __wbg_call_guard();
        if (this.__wbg_inst === __wbg_instance_id) wasm.__wbg_psdchannellistjs_free(ptr, 0);

    }
    /**
     * How many channels are the picture's own colours and transparency.
     * @returns {number}
     */
    get in_picture() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.psdchannellistjs_in_picture(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {string[]}
     */
    get names() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.psdchannellistjs_names(this.__wbg_ptr);
        var v1 = getArrayJsValueFromWasm0(ret[0], ret[1]);
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
}
if (Symbol.dispose) PsdChannelListJs.prototype[Symbol.dispose] = PsdChannelListJs.prototype.free;

/**
 * A whole PSD/PSB composite from `decode_psd_composite`.
 */
export class PsdCompositeJs {
    static __wrap(ptr) {
        const obj = Object.create(PsdCompositeJs.prototype);
        obj.__wbg_ptr = ptr;
        Object.defineProperty(obj, '__wbg_inst', { value: __wbg_instance_id, writable: true });

        PsdCompositeJsFinalization.register(obj, { ptr, instance: __wbg_instance_id }, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        PsdCompositeJsFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        __wbg_call_guard();
        if (this.__wbg_inst === __wbg_instance_id) wasm.__wbg_psdcompositejs_free(ptr, 0);

    }
    /**
     * 8, or 16 when `take_data` holds little-endian `u16` samples.
     * @returns {number}
     */
    get depth() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.psdcompositejs_depth(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {boolean}
     */
    get grayscale() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.psdcompositejs_grayscale(this.__wbg_ptr);
        return ret !== 0;
    }
    /**
     * @returns {number}
     */
    get height() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.psdcompositejs_height(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * How many inks of a multichannel document the picture is printed with.
     * @returns {number}
     */
    get inks() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.psdcompositejs_inks(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {boolean}
     */
    get lab() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.psdcompositejs_lab(this.__wbg_ptr);
        return ret !== 0;
    }
    /**
     * The RGBA samples; empty once taken.
     * @returns {Uint8Array}
     */
    take_data() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.psdcompositejs_take_data(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * @returns {number}
     */
    get width() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.psdcompositejs_width(this.__wbg_ptr);
        return ret >>> 0;
    }
}
if (Symbol.dispose) PsdCompositeJs.prototype[Symbol.dispose] = PsdCompositeJs.prototype.free;

/**
 * Composite row offsets of an RGB or grayscale Photoshop document, for the
 * parallel decode.
 */
export class PsdCompositePlanJs {
    static __wrap(ptr) {
        const obj = Object.create(PsdCompositePlanJs.prototype);
        obj.__wbg_ptr = ptr;
        Object.defineProperty(obj, '__wbg_inst', { value: __wbg_instance_id, writable: true });

        PsdCompositePlanJsFinalization.register(obj, { ptr, instance: __wbg_instance_id }, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        PsdCompositePlanJsFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        __wbg_call_guard();
        if (this.__wbg_inst === __wbg_instance_id) wasm.__wbg_psdcompositeplanjs_free(ptr, 0);

    }
    /**
     * 0 raw, 1 PackBits.
     * @returns {number}
     */
    get compression() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.psdcompositeplanjs_compression(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * Bits per sample: 8, 16 or 32.
     * @returns {number}
     */
    get depth() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.psdcompositeplanjs_depth(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {boolean}
     */
    get global_alpha() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.psdcompositeplanjs_global_alpha(this.__wbg_ptr);
        return ret !== 0;
    }
    /**
     * @returns {boolean}
     */
    get grayscale() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.psdcompositeplanjs_grayscale(this.__wbg_ptr);
        return ret !== 0;
    }
    /**
     * @returns {number}
     */
    get height() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.psdcompositeplanjs_height(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * Lab samples, converted to sRGB by the row decoder.
     * @returns {boolean}
     */
    get lab() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.psdcompositeplanjs_lab(this.__wbg_ptr);
        return ret !== 0;
    }
    /**
     * @returns {Uint32Array}
     */
    get row_counts() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.psdcompositeplanjs_row_counts(this.__wbg_ptr);
        var v1 = getArrayU32FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
    /**
     * `channels * height` row starts, channel-major.
     * @returns {Float64Array}
     */
    get row_offsets() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.psdcompositeplanjs_row_offsets(this.__wbg_ptr);
        var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v1;
    }
    /**
     * The output byte (0-3) each planned channel lands in.
     * @returns {Uint8Array}
     */
    get targets() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.psdcompositeplanjs_targets(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * @returns {number}
     */
    get width() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.psdcompositeplanjs_width(this.__wbg_ptr);
        return ret >>> 0;
    }
}
if (Symbol.dispose) PsdCompositePlanJs.prototype[Symbol.dispose] = PsdCompositePlanJs.prototype.free;

/**
 * A decoded range's native little-endian sample bytes, their min/max and,
 * optionally, its channel planes (TIFF strips, HDR rows and EXR ZIP blocks).
 */
export class RawRangeResult {
    static __wrap(ptr) {
        const obj = Object.create(RawRangeResult.prototype);
        obj.__wbg_ptr = ptr;
        Object.defineProperty(obj, '__wbg_inst', { value: __wbg_instance_id, writable: true });

        RawRangeResultFinalization.register(obj, { ptr, instance: __wbg_instance_id }, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        RawRangeResultFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        __wbg_call_guard();
        if (this.__wbg_inst === __wbg_instance_id) wasm.__wbg_rawrangeresult_free(ptr, 0);

    }
    /**
     * One-shot like `take_data`, but into the start of a JavaScript-owned
     * array, so a worker can assemble its range in place. Returns the byte
     * count.
     *
     * # Errors
     *
     * The target is shorter than the bytes.
     * @param {Uint8Array} target
     * @returns {number}
     */
    copy_data_into(target) {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.rawrangeresult_copy_data_into(this.__wbg_ptr, target);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return ret[0] >>> 0;
    }
    /**
     * False when the carrier has no Rust-side scan; the caller then scans.
     * @returns {boolean}
     */
    get has_range() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.rawrangeresult_has_range(this.__wbg_ptr);
        return ret !== 0;
    }
    /**
     * @returns {number}
     */
    get max() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.rawrangeresult_max(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {number}
     */
    get min() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.rawrangeresult_min(this.__wbg_ptr);
        return ret;
    }
    /**
     * One-shot: the bytes are moved out.
     * @returns {Uint8Array}
     */
    take_data() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.rawrangeresult_take_data(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * One-shot: the channel planes, plane after plane, when they were asked
     * for (`output_channels` > 1); empty otherwise.
     * @returns {Uint8Array}
     */
    take_planes() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.rawrangeresult_take_planes(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
}
if (Symbol.dispose) RawRangeResult.prototype[Symbol.dispose] = RawRangeResult.prototype.free;

/**
 * Persistent full-resolution RGBA compositor used by the layer worker.
 *
 * Keeping the accumulation buffer in WASM is important: only each source
 * layer crosses the JS/WASM boundary once and only the finished composite is
 * copied back. The TypeScript compositor remains the correctness fallback for
 * hierarchy, masks, adjustments, arithmetic modes, and non-RGBA stacks.
 */
export class RgbaLayerCompositor {
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        RgbaLayerCompositorFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        __wbg_call_guard();
        if (this.__wbg_inst === __wbg_instance_id) wasm.__wbg_rgbalayercompositor_free(ptr, 0);

    }
    /**
     * @param {Float32Array | number[]} source
     * @param {number} source_type_max
     * @param {number} opacity
     * @param {number} blend_mode
     */
    add_arithmetic_f32_surface(source, source_type_max, opacity, blend_mode) {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        const val2 = +source_type_max;
        const val3 = +opacity;
        const val4 = +blend_mode;
        const ptr0 = passArrayF32ToWasm0(source, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        let ret;
        __wbg_call_guard();
        ret = wasm.rgbalayercompositor_add_arithmetic_f32_surface(this.__wbg_ptr, ptr0, len0, val2, val3, val4);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * @param {Float32Array | number[]} source
     * @param {number} width
     * @param {number} height
     * @param {number} channels
     * @param {number} source_type_max
     * @param {number} offset_x
     * @param {number} offset_y
     * @param {number} opacity
     * @param {number} blend_mode
     */
    add_channels_f32(source, width, height, channels, source_type_max, offset_x, offset_y, opacity, blend_mode) {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        const val2 = +width;
        const val3 = +height;
        const val4 = +channels;
        const val5 = +source_type_max;
        const val6 = +offset_x;
        const val7 = +offset_y;
        const val8 = +opacity;
        const val9 = +blend_mode;
        const ptr0 = passArrayF32ToWasm0(source, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        let ret;
        __wbg_call_guard();
        ret = wasm.rgbalayercompositor_add_channels_f32(this.__wbg_ptr, ptr0, len0, val2, val3, val4, val5, val6, val7, val8, val9);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * @param {Float64Array | number[]} source
     * @param {number} width
     * @param {number} height
     * @param {number} channels
     * @param {number} source_type_max
     * @param {number} offset_x
     * @param {number} offset_y
     * @param {number} opacity
     * @param {number} blend_mode
     */
    add_channels_f64(source, width, height, channels, source_type_max, offset_x, offset_y, opacity, blend_mode) {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        const val2 = +width;
        const val3 = +height;
        const val4 = +channels;
        const val5 = +source_type_max;
        const val6 = +offset_x;
        const val7 = +offset_y;
        const val8 = +opacity;
        const val9 = +blend_mode;
        const ptr0 = passArrayF64ToWasm0(source, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        let ret;
        __wbg_call_guard();
        ret = wasm.rgbalayercompositor_add_channels_f64(this.__wbg_ptr, ptr0, len0, val2, val3, val4, val5, val6, val7, val8, val9);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * @param {Int16Array | number[]} source
     * @param {number} width
     * @param {number} height
     * @param {number} channels
     * @param {number} source_type_max
     * @param {number} offset_x
     * @param {number} offset_y
     * @param {number} opacity
     * @param {number} blend_mode
     */
    add_channels_i16(source, width, height, channels, source_type_max, offset_x, offset_y, opacity, blend_mode) {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        const val2 = +width;
        const val3 = +height;
        const val4 = +channels;
        const val5 = +source_type_max;
        const val6 = +offset_x;
        const val7 = +offset_y;
        const val8 = +opacity;
        const val9 = +blend_mode;
        const ptr0 = passArray16ToWasm0(source, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        let ret;
        __wbg_call_guard();
        ret = wasm.rgbalayercompositor_add_channels_i16(this.__wbg_ptr, ptr0, len0, val2, val3, val4, val5, val6, val7, val8, val9);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * @param {Int32Array | number[]} source
     * @param {number} width
     * @param {number} height
     * @param {number} channels
     * @param {number} source_type_max
     * @param {number} offset_x
     * @param {number} offset_y
     * @param {number} opacity
     * @param {number} blend_mode
     */
    add_channels_i32(source, width, height, channels, source_type_max, offset_x, offset_y, opacity, blend_mode) {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        const val2 = +width;
        const val3 = +height;
        const val4 = +channels;
        const val5 = +source_type_max;
        const val6 = +offset_x;
        const val7 = +offset_y;
        const val8 = +opacity;
        const val9 = +blend_mode;
        const ptr0 = passArray32ToWasm0(source, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        let ret;
        __wbg_call_guard();
        ret = wasm.rgbalayercompositor_add_channels_i32(this.__wbg_ptr, ptr0, len0, val2, val3, val4, val5, val6, val7, val8, val9);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * @param {Int8Array | number[]} source
     * @param {number} width
     * @param {number} height
     * @param {number} channels
     * @param {number} source_type_max
     * @param {number} offset_x
     * @param {number} offset_y
     * @param {number} opacity
     * @param {number} blend_mode
     */
    add_channels_i8(source, width, height, channels, source_type_max, offset_x, offset_y, opacity, blend_mode) {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        const val2 = +width;
        const val3 = +height;
        const val4 = +channels;
        const val5 = +source_type_max;
        const val6 = +offset_x;
        const val7 = +offset_y;
        const val8 = +opacity;
        const val9 = +blend_mode;
        const ptr0 = passArray8ToWasm0(source, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        let ret;
        __wbg_call_guard();
        ret = wasm.rgbalayercompositor_add_channels_i8(this.__wbg_ptr, ptr0, len0, val2, val3, val4, val5, val6, val7, val8, val9);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * @param {Uint16Array | number[]} source
     * @param {number} width
     * @param {number} height
     * @param {number} channels
     * @param {number} source_type_max
     * @param {number} offset_x
     * @param {number} offset_y
     * @param {number} opacity
     * @param {number} blend_mode
     */
    add_channels_u16(source, width, height, channels, source_type_max, offset_x, offset_y, opacity, blend_mode) {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        const val2 = +width;
        const val3 = +height;
        const val4 = +channels;
        const val5 = +source_type_max;
        const val6 = +offset_x;
        const val7 = +offset_y;
        const val8 = +opacity;
        const val9 = +blend_mode;
        const ptr0 = passArray16ToWasm0(source, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        let ret;
        __wbg_call_guard();
        ret = wasm.rgbalayercompositor_add_channels_u16(this.__wbg_ptr, ptr0, len0, val2, val3, val4, val5, val6, val7, val8, val9);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * @param {Uint32Array | number[]} source
     * @param {number} width
     * @param {number} height
     * @param {number} channels
     * @param {number} source_type_max
     * @param {number} offset_x
     * @param {number} offset_y
     * @param {number} opacity
     * @param {number} blend_mode
     */
    add_channels_u32(source, width, height, channels, source_type_max, offset_x, offset_y, opacity, blend_mode) {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        const val2 = +width;
        const val3 = +height;
        const val4 = +channels;
        const val5 = +source_type_max;
        const val6 = +offset_x;
        const val7 = +offset_y;
        const val8 = +opacity;
        const val9 = +blend_mode;
        const ptr0 = passArray32ToWasm0(source, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        let ret;
        __wbg_call_guard();
        ret = wasm.rgbalayercompositor_add_channels_u32(this.__wbg_ptr, ptr0, len0, val2, val3, val4, val5, val6, val7, val8, val9);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * @param {Uint8Array | number[]} source
     * @param {number} width
     * @param {number} height
     * @param {number} channels
     * @param {number} source_type_max
     * @param {number} offset_x
     * @param {number} offset_y
     * @param {number} opacity
     * @param {number} blend_mode
     */
    add_channels_u8(source, width, height, channels, source_type_max, offset_x, offset_y, opacity, blend_mode) {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        const val2 = +width;
        const val3 = +height;
        const val4 = +channels;
        const val5 = +source_type_max;
        const val6 = +offset_x;
        const val7 = +offset_y;
        const val8 = +opacity;
        const val9 = +blend_mode;
        const ptr0 = passArray8ToWasm0(source, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        let ret;
        __wbg_call_guard();
        ret = wasm.rgbalayercompositor_add_channels_u8(this.__wbg_ptr, ptr0, len0, val2, val3, val4, val5, val6, val7, val8, val9);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * @param {Float32Array | number[]} source
     * @param {number} width
     * @param {number} height
     * @param {number} source_type_max
     * @param {number} offset_x
     * @param {number} offset_y
     * @param {number} opacity
     * @param {number} blend_mode
     */
    add_f32(source, width, height, source_type_max, offset_x, offset_y, opacity, blend_mode) {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        const val2 = +width;
        const val3 = +height;
        const val4 = +source_type_max;
        const val5 = +offset_x;
        const val6 = +offset_y;
        const val7 = +opacity;
        const val8 = +blend_mode;
        const ptr0 = passArrayF32ToWasm0(source, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        let ret;
        __wbg_call_guard();
        ret = wasm.rgbalayercompositor_add_f32(this.__wbg_ptr, ptr0, len0, val2, val3, val4, val5, val6, val7, val8);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * @param {Uint16Array | number[]} source
     * @param {number} width
     * @param {number} height
     * @param {number} source_type_max
     * @param {number} offset_x
     * @param {number} offset_y
     * @param {number} opacity
     * @param {number} blend_mode
     */
    add_u16(source, width, height, source_type_max, offset_x, offset_y, opacity, blend_mode) {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        const val2 = +width;
        const val3 = +height;
        const val4 = +source_type_max;
        const val5 = +offset_x;
        const val6 = +offset_y;
        const val7 = +opacity;
        const val8 = +blend_mode;
        const ptr0 = passArray16ToWasm0(source, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        let ret;
        __wbg_call_guard();
        ret = wasm.rgbalayercompositor_add_u16(this.__wbg_ptr, ptr0, len0, val2, val3, val4, val5, val6, val7, val8);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * @param {Uint8Array | number[]} source
     * @param {number} width
     * @param {number} height
     * @param {number} offset_x
     * @param {number} offset_y
     * @param {number} opacity
     * @param {number} blend_mode
     */
    add_u8(source, width, height, offset_x, offset_y, opacity, blend_mode) {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        const val2 = +width;
        const val3 = +height;
        const val4 = +offset_x;
        const val5 = +offset_y;
        const val6 = +opacity;
        const val7 = +blend_mode;
        const ptr0 = passArray8ToWasm0(source, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        let ret;
        __wbg_call_guard();
        ret = wasm.rgbalayercompositor_add_u8(this.__wbg_ptr, ptr0, len0, val2, val3, val4, val5, val6, val7);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * @param {Float32Array | number[]} source
     * @param {number} source_type_max
     * @param {number} condition
     * @param {number} threshold
     */
    apply_brightness_mask_f32_surface(source, source_type_max, condition, threshold) {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        const val2 = +source_type_max;
        const val3 = +condition;
        const val4 = +threshold;
        const ptr0 = passArrayF32ToWasm0(source, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        let ret;
        __wbg_call_guard();
        ret = wasm.rgbalayercompositor_apply_brightness_mask_f32_surface(this.__wbg_ptr, ptr0, len0, val2, val3, val4);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * @param {Float32Array | number[]} source
     * @param {number} width
     * @param {number} height
     * @param {number} source_type_max
     * @param {number} offset_x
     * @param {number} offset_y
     */
    begin_isolated_f32(source, width, height, source_type_max, offset_x, offset_y) {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        const val2 = +width;
        const val3 = +height;
        const val4 = +source_type_max;
        const val5 = +offset_x;
        const val6 = +offset_y;
        const ptr0 = passArrayF32ToWasm0(source, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        let ret;
        __wbg_call_guard();
        ret = wasm.rgbalayercompositor_begin_isolated_f32(this.__wbg_ptr, ptr0, len0, val2, val3, val4, val5, val6);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * @param {Uint16Array | number[]} source
     * @param {number} width
     * @param {number} height
     * @param {number} source_type_max
     * @param {number} offset_x
     * @param {number} offset_y
     */
    begin_isolated_u16(source, width, height, source_type_max, offset_x, offset_y) {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        const val2 = +width;
        const val3 = +height;
        const val4 = +source_type_max;
        const val5 = +offset_x;
        const val6 = +offset_y;
        const ptr0 = passArray16ToWasm0(source, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        let ret;
        __wbg_call_guard();
        ret = wasm.rgbalayercompositor_begin_isolated_u16(this.__wbg_ptr, ptr0, len0, val2, val3, val4, val5, val6);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * Start an isolated clipping surface from one 8-bit RGBA raster. Filters
     * modify this straight-colour surface before its original blend mode and
     * opacity are applied to the main document.
     * @param {Uint8Array | number[]} source
     * @param {number} width
     * @param {number} height
     * @param {number} offset_x
     * @param {number} offset_y
     */
    begin_isolated_u8(source, width, height, offset_x, offset_y) {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        const val2 = +width;
        const val3 = +height;
        const val4 = +offset_x;
        const val5 = +offset_y;
        const ptr0 = passArray8ToWasm0(source, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        let ret;
        __wbg_call_guard();
        ret = wasm.rgbalayercompositor_begin_isolated_u8(this.__wbg_ptr, ptr0, len0, val2, val3, val4, val5);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * @returns {number}
     */
    get covered_count() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.rgbalayercompositor_covered_count(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @param {number} opacity
     * @param {number} blend_mode
     */
    finish_isolated(opacity, blend_mode) {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.rgbalayercompositor_finish_isolated(this.__wbg_ptr, opacity, blend_mode);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * @param {Float32Array | number[]} source
     * @param {number} source_type_max
     * @param {number} opacity
     * @param {number} blend_mode
     */
    isolated_add_arithmetic_f32_surface(source, source_type_max, opacity, blend_mode) {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        const val2 = +source_type_max;
        const val3 = +opacity;
        const val4 = +blend_mode;
        const ptr0 = passArrayF32ToWasm0(source, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        let ret;
        __wbg_call_guard();
        ret = wasm.rgbalayercompositor_isolated_add_arithmetic_f32_surface(this.__wbg_ptr, ptr0, len0, val2, val3, val4);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * @param {Float32Array | number[]} source
     * @param {number} source_type_max
     * @param {number} opacity
     * @param {number} blend_mode
     */
    isolated_add_f32_surface(source, source_type_max, opacity, blend_mode) {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        const val2 = +source_type_max;
        const val3 = +opacity;
        const val4 = +blend_mode;
        const ptr0 = passArrayF32ToWasm0(source, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        let ret;
        __wbg_call_guard();
        ret = wasm.rgbalayercompositor_isolated_add_f32_surface(this.__wbg_ptr, ptr0, len0, val2, val3, val4);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * @param {Float32Array | number[]} mask
     * @param {number} width
     * @param {number} height
     * @param {number} channels
     * @param {number} type_max
     * @param {number} offset_x
     * @param {number} offset_y
     * @param {boolean} invert
     */
    isolated_apply_alpha_mask_f32(mask, width, height, channels, type_max, offset_x, offset_y, invert) {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        const val2 = +width;
        const val3 = +height;
        const val4 = +channels;
        const val5 = +type_max;
        const val6 = +offset_x;
        const val7 = +offset_y;
        const val8 = +invert;
        const ptr0 = passArrayF32ToWasm0(mask, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        let ret;
        __wbg_call_guard();
        ret = wasm.rgbalayercompositor_isolated_apply_alpha_mask_f32(this.__wbg_ptr, ptr0, len0, val2, val3, val4, val5, val6, val7, val8);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * @param {Uint16Array | number[]} mask
     * @param {number} width
     * @param {number} height
     * @param {number} channels
     * @param {number} type_max
     * @param {number} offset_x
     * @param {number} offset_y
     * @param {boolean} invert
     */
    isolated_apply_alpha_mask_u16(mask, width, height, channels, type_max, offset_x, offset_y, invert) {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        const val2 = +width;
        const val3 = +height;
        const val4 = +channels;
        const val5 = +type_max;
        const val6 = +offset_x;
        const val7 = +offset_y;
        const val8 = +invert;
        const ptr0 = passArray16ToWasm0(mask, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        let ret;
        __wbg_call_guard();
        ret = wasm.rgbalayercompositor_isolated_apply_alpha_mask_u16(this.__wbg_ptr, ptr0, len0, val2, val3, val4, val5, val6, val7, val8);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * @param {Uint8Array | number[]} mask
     * @param {number} width
     * @param {number} height
     * @param {number} channels
     * @param {number} type_max
     * @param {number} offset_x
     * @param {number} offset_y
     * @param {boolean} invert
     */
    isolated_apply_alpha_mask_u8(mask, width, height, channels, type_max, offset_x, offset_y, invert) {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        const val2 = +width;
        const val3 = +height;
        const val4 = +channels;
        const val5 = +type_max;
        const val6 = +offset_x;
        const val7 = +offset_y;
        const val8 = +invert;
        const ptr0 = passArray8ToWasm0(mask, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        let ret;
        __wbg_call_guard();
        ret = wasm.rgbalayercompositor_isolated_apply_alpha_mask_u8(this.__wbg_ptr, ptr0, len0, val2, val3, val4, val5, val6, val7, val8);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * Apply the remaining pixel-local document adjustments. The operation
     * codes and compact parameter layouts are defined by the layer worker:
     * 5 channel mixer, 6 color balance, 7 black & white, 8 threshold,
     * 9 posterize, 10 gradient-map LUT; `directAdjustment` in
     * layer-adjustment-math.ts lists the numbers of each.
     * @param {number} operation
     * @param {Float32Array | number[]} parameters
     * @param {number} amount
     */
    isolated_apply_direct(operation, parameters, amount) {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        const val2 = +operation;
        const val3 = +amount;
        const ptr0 = passArrayF32ToWasm0(parameters, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        let ret;
        __wbg_call_guard();
        ret = wasm.rgbalayercompositor_isolated_apply_direct(this.__wbg_ptr, val2, ptr0, len0, val3);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * Apply a hue/saturation adjustment; `Hue::read` documents `parameters`.
     * @param {Float64Array | number[]} parameters
     * @param {number} amount
     */
    isolated_apply_hue(parameters, amount) {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        const val2 = +amount;
        const ptr0 = passArrayF64ToWasm0(parameters, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        let ret;
        __wbg_call_guard();
        ret = wasm.rgbalayercompositor_isolated_apply_hue(this.__wbg_ptr, ptr0, len0, val2);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * Apply one LUT per channel, all of one length, to the active isolated surface.
     * Values in the LUT use the compositor's native value range.
     * @param {Float32Array | number[]} tables
     * @param {number} amount
     */
    isolated_apply_lut(tables, amount) {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        const val2 = +amount;
        const ptr0 = passArrayF32ToWasm0(tables, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        let ret;
        __wbg_call_guard();
        ret = wasm.rgbalayercompositor_isolated_apply_lut(this.__wbg_ptr, ptr0, len0, val2);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    isolated_begin_masked_adjustment() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.rgbalayercompositor_isolated_begin_masked_adjustment(this.__wbg_ptr);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * @param {Float32Array | number[]} mask
     * @param {number} width
     * @param {number} height
     * @param {number} channels
     * @param {number} type_max
     * @param {number} offset_x
     * @param {number} offset_y
     * @param {boolean} invert
     */
    isolated_finish_masked_adjustment_f32(mask, width, height, channels, type_max, offset_x, offset_y, invert) {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        const val2 = +width;
        const val3 = +height;
        const val4 = +channels;
        const val5 = +type_max;
        const val6 = +offset_x;
        const val7 = +offset_y;
        const val8 = +invert;
        const ptr0 = passArrayF32ToWasm0(mask, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        let ret;
        __wbg_call_guard();
        ret = wasm.rgbalayercompositor_isolated_finish_masked_adjustment_f32(this.__wbg_ptr, ptr0, len0, val2, val3, val4, val5, val6, val7, val8);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * @param {Uint16Array | number[]} mask
     * @param {number} width
     * @param {number} height
     * @param {number} channels
     * @param {number} type_max
     * @param {number} offset_x
     * @param {number} offset_y
     * @param {boolean} invert
     */
    isolated_finish_masked_adjustment_u16(mask, width, height, channels, type_max, offset_x, offset_y, invert) {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        const val2 = +width;
        const val3 = +height;
        const val4 = +channels;
        const val5 = +type_max;
        const val6 = +offset_x;
        const val7 = +offset_y;
        const val8 = +invert;
        const ptr0 = passArray16ToWasm0(mask, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        let ret;
        __wbg_call_guard();
        ret = wasm.rgbalayercompositor_isolated_finish_masked_adjustment_u16(this.__wbg_ptr, ptr0, len0, val2, val3, val4, val5, val6, val7, val8);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * @param {Uint8Array | number[]} mask
     * @param {number} width
     * @param {number} height
     * @param {number} channels
     * @param {number} type_max
     * @param {number} offset_x
     * @param {number} offset_y
     * @param {boolean} invert
     */
    isolated_finish_masked_adjustment_u8(mask, width, height, channels, type_max, offset_x, offset_y, invert) {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        const val2 = +width;
        const val3 = +height;
        const val4 = +channels;
        const val5 = +type_max;
        const val6 = +offset_x;
        const val7 = +offset_y;
        const val8 = +invert;
        const ptr0 = passArray8ToWasm0(mask, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        let ret;
        __wbg_call_guard();
        ret = wasm.rgbalayercompositor_isolated_finish_masked_adjustment_u8(this.__wbg_ptr, ptr0, len0, val2, val3, val4, val5, val6, val7, val8);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * @returns {number}
     */
    get max_value() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.rgbalayercompositor_max_value(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {number}
     */
    get min_value() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.rgbalayercompositor_min_value(this.__wbg_ptr);
        return ret;
    }
    /**
     * @param {number} width
     * @param {number} height
     * @param {number} type_max
     */
    constructor(width, height, type_max) {
        let ret;
        __wbg_call_guard();
        ret = wasm.rgbalayercompositor_new(width, height, type_max);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        this.__wbg_ptr = ret[0];
        Object.defineProperty(this, '__wbg_inst', { value: __wbg_instance_id, writable: true });
        RgbaLayerCompositorFinalization.register(this, { ptr: ret[0], instance: __wbg_instance_id }, this);
        return this;
    }
    /**
     * @returns {Float32Array}
     */
    take_data() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.rgbalayercompositor_take_data(this.__wbg_ptr);
        var v1 = getArrayF32FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
    /**
     * @param {number} channels
     * @returns {Float32Array}
     */
    take_data_as_channels(channels) {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.rgbalayercompositor_take_data_as_channels(this.__wbg_ptr, channels);
        if (ret[3]) {
            throw takeFromExternrefTable0(ret[2]);
        }
        var v1 = getArrayF32FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
    /**
     * @returns {Float32Array}
     */
    take_isolated_surface() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.rgbalayercompositor_take_isolated_surface(this.__wbg_ptr);
        if (ret[3]) {
            throw takeFromExternrefTable0(ret[2]);
        }
        var v1 = getArrayF32FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
}
if (Symbol.dispose) RgbaLayerCompositor.prototype[Symbol.dispose] = RgbaLayerCompositor.prototype.free;

/**
 * A TGA or BMP decoded to top-down RGBA8, with what the file declared.
 */
export class RgbaRasterResult {
    static __wrap(ptr) {
        const obj = Object.create(RgbaRasterResult.prototype);
        obj.__wbg_ptr = ptr;
        Object.defineProperty(obj, '__wbg_inst', { value: __wbg_instance_id, writable: true });

        RgbaRasterResultFinalization.register(obj, { ptr, instance: __wbg_instance_id }, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        RgbaRasterResultFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        __wbg_call_guard();
        if (this.__wbg_inst === __wbg_instance_id) wasm.__wbg_rgbarasterresult_free(ptr, 0);

    }
    /**
     * The first of them in the raster.
     * @returns {number}
     */
    get first_row() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.rgbarasterresult_first_row(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {boolean}
     */
    get has_alpha() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.rgbarasterresult_has_alpha(this.__wbg_ptr);
        return ret !== 0;
    }
    /**
     * @returns {number}
     */
    get height() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.rgbarasterresult_height(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {boolean}
     */
    get is_grey() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.rgbarasterresult_is_grey(this.__wbg_ptr);
        return ret !== 0;
    }
    /**
     * @returns {number}
     */
    get pixel_depth() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.rgbarasterresult_pixel_depth(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * Rows the file holds, in stored order.
     * @returns {number}
     */
    get rows_present() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.rgbarasterresult_rows_present(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {boolean}
     */
    get run_length() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.rgbarasterresult_run_length(this.__wbg_ptr);
        return ret !== 0;
    }
    /**
     * One-shot move of the RGBA8 raster.
     * @returns {Uint8Array}
     */
    take_rgba() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.rgbarasterresult_take_rgba(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * @returns {number}
     */
    get width() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.rgbarasterresult_width(this.__wbg_ptr);
        return ret >>> 0;
    }
}
if (Symbol.dispose) RgbaRasterResult.prototype[Symbol.dispose] = RgbaRasterResult.prototype.free;

/**
 * Views of one SDT file, which keep its last block decompressed.
 */
export class SdtViews {
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        SdtViewsFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        __wbg_call_guard();
        if (this.__wbg_inst === __wbg_instance_id) wasm.__wbg_sdtviews_free(ptr, 0);

    }
    /**
     * Photon counts per time bin, summed over rows of pixels (`y, x, length`).
     * @param {Uint8Array | number[]} data
     * @param {string} options_json
     * @param {Uint32Array | number[]} spans
     * @returns {Float64Array}
     */
    curve(data, options_json, spans) {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ptr0, len0, ptr1, len1, ptr2, len2;
        try {
            ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
            len0 = WASM_VECTOR_LEN;
            ptr1 = passStringToWasm0(options_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            len1 = WASM_VECTOR_LEN;
            ptr2 = passArray32ToWasm0(spans, wasm.__wbindgen_malloc);
            len2 = WASM_VECTOR_LEN;
        } catch (e) {
            if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 4, 4); }
            if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
            if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
            throw e;
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.sdtviews_curve(this.__wbg_ptr, ptr0, len0, ptr1, len1, ptr2, len2);
        if (ret[3]) {
            throw takeFromExternrefTable0(ret[2]);
        }
        var v4 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v4;
    }
    /**
     * @param {Uint8Array | number[]} data
     * @param {string} options_json
     * @returns {DecodedArray}
     */
    decode(data, options_json) {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ptr0, len0, ptr1, len1;
        try {
            ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
            len0 = WASM_VECTOR_LEN;
            ptr1 = passStringToWasm0(options_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            len1 = WASM_VECTOR_LEN;
        } catch (e) {
            if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
            if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
            throw e;
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.sdtviews_decode(this.__wbg_ptr, ptr0, len0, ptr1, len1);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return DecodedArray.__wrap(ret[0]);
    }
    constructor() {
        let ret;
        __wbg_call_guard();
        ret = wasm.sdtviews_new();
        this.__wbg_ptr = ret;
        Object.defineProperty(this, '__wbg_inst', { value: __wbg_instance_id, writable: true });
        SdtViewsFinalization.register(this, { ptr: ret, instance: __wbg_instance_id }, this);
        return this;
    }
}
if (Symbol.dispose) SdtViews.prototype[Symbol.dispose] = SdtViews.prototype.free;

/**
 * Object count / area-fraction as a function of threshold, for the stability
 * curve UI. Small result (default 64 points), so getters clone.
 */
export class StabilityCurveResult {
    static __wrap(ptr) {
        const obj = Object.create(StabilityCurveResult.prototype);
        obj.__wbg_ptr = ptr;
        Object.defineProperty(obj, '__wbg_inst', { value: __wbg_instance_id, writable: true });

        StabilityCurveResultFinalization.register(obj, { ptr, instance: __wbg_instance_id }, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        StabilityCurveResultFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        __wbg_call_guard();
        if (this.__wbg_inst === __wbg_instance_id) wasm.__wbg_stabilitycurveresult_free(ptr, 0);

    }
    /**
     * @returns {Float64Array}
     */
    get area_fractions() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.stabilitycurveresult_area_fractions(this.__wbg_ptr);
        var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v1;
    }
    /**
     * @returns {Int32Array}
     */
    get bins() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.stabilitycurveresult_bins(this.__wbg_ptr);
        var v1 = getArrayI32FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
    /**
     * @returns {Uint32Array}
     */
    get object_counts() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.stabilitycurveresult_object_counts(this.__wbg_ptr);
        var v1 = getArrayU32FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
    /**
     * @returns {number}
     */
    get plateau_width() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.stabilitycurveresult_plateau_width(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {number}
     */
    get suggested_bin() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.stabilitycurveresult_suggested_bin(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {Float64Array}
     */
    get values() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.stabilitycurveresult_values(this.__wbg_ptr);
        var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v1;
    }
}
if (Symbol.dispose) StabilityCurveResult.prototype[Symbol.dispose] = StabilityCurveResult.prototype.free;

export class TiffFloatStripPlanJs {
    static __wrap(ptr) {
        const obj = Object.create(TiffFloatStripPlanJs.prototype);
        obj.__wbg_ptr = ptr;
        Object.defineProperty(obj, '__wbg_inst', { value: __wbg_instance_id, writable: true });

        TiffFloatStripPlanJsFinalization.register(obj, { ptr, instance: __wbg_instance_id }, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        TiffFloatStripPlanJsFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        __wbg_call_guard();
        if (this.__wbg_inst === __wbg_instance_id) wasm.__wbg_tifffloatstripplanjs_free(ptr, 0);

    }
    /**
     * @returns {number}
     */
    get bits_per_sample() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tifffloatstripplanjs_bits_per_sample(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * Blocks in the file, which is what `offsets`/`counts` list.
     * @returns {number}
     */
    get block_count() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tifffloatstripplanjs_block_count(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get blocks_across() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tifffloatstripplanjs_blocks_across(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * All plane blocks across one full-width band.
     * @returns {number}
     */
    get blocks_per_unit() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tifffloatstripplanjs_blocks_per_unit(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get channels() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tifffloatstripplanjs_channels(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get compression() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tifffloatstripplanjs_compression(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {Float64Array}
     */
    get counts() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tifffloatstripplanjs_counts(this.__wbg_ptr);
        var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v1;
    }
    /**
     * @returns {number}
     */
    get height() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tifffloatstripplanjs_height(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * `JPEGTables` to complete each JPEG block with before decoding it; empty
     * when there are none or the file is not JPEG-compressed.
     * @returns {Uint8Array}
     */
    get jpeg_tables() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tifffloatstripplanjs_jpeg_tables(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * @returns {number}
     */
    get lerc_additional_compression() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tifffloatstripplanjs_lerc_additional_compression(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {boolean}
     */
    get little_endian() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tifffloatstripplanjs_little_endian(this.__wbg_ptr);
        return ret !== 0;
    }
    /**
     * Strip byte offsets as f64 (exact for any offset below 2^53, which covers
     * BigTIFF in practice and avoids BigInt64Array plumbing on the JS side).
     * @returns {Float64Array}
     */
    get offsets() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tifffloatstripplanjs_offsets(this.__wbg_ptr);
        var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v1;
    }
    /**
     * @returns {number}
     */
    get orientation() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tifffloatstripplanjs_orientation(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get photometric_interpretation() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tifffloatstripplanjs_photometric_interpretation(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get planar_configuration() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tifffloatstripplanjs_planar_configuration(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get predictor() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tifffloatstripplanjs_predictor(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {TiffPreviewInput}
     */
    preview_input() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tifffloatstripplanjs_preview_input(this.__wbg_ptr);
        return TiffPreviewInput.__wrap(ret);
    }
    /**
     * @returns {number}
     */
    get rows_per_strip() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tifffloatstripplanjs_rows_per_strip(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get sample_format() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tifffloatstripplanjs_sample_format(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * Units of work, NOT blocks: tile rows for a tiled file.
     * @returns {number}
     */
    get strip_count() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tifffloatstripplanjs_strip_count(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get tile_length() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tifffloatstripplanjs_tile_length(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get tile_width() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tifffloatstripplanjs_tile_width(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get width() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tifffloatstripplanjs_width(this.__wbg_ptr);
        return ret >>> 0;
    }
}
if (Symbol.dispose) TiffFloatStripPlanJs.prototype[Symbol.dispose] = TiffFloatStripPlanJs.prototype.free;

/**
 * Owned scratch for one file-backed TIFF band. The host writes directly
 * into the current memory buffer at the offset returned by input_ptr.
 */
export class TiffPreviewInput {
    static __wrap(ptr) {
        const obj = Object.create(TiffPreviewInput.prototype);
        obj.__wbg_ptr = ptr;
        Object.defineProperty(obj, '__wbg_inst', { value: __wbg_instance_id, writable: true });

        TiffPreviewInputFinalization.register(obj, { ptr, instance: __wbg_instance_id }, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        TiffPreviewInputFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        __wbg_call_guard();
        if (this.__wbg_inst === __wbg_instance_id) wasm.__wbg_tiffpreviewinput_free(ptr, 0);

    }
    /**
     * The caller must discard its view before any other WASM call.
     * @param {number} length
     * @returns {number}
     */
    input_ptr(length) {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tiffpreviewinput_input_ptr(this.__wbg_ptr, length);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return ret[0] >>> 0;
    }
    /**
     * @returns {any}
     */
    get memory() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tiffpreviewinput_memory(this.__wbg_ptr);
        return ret;
    }
    /**
     * @param {Uint32Array | number[]} counts
     * @param {number} first
     * @param {number} rows
     * @param {number} step
     * @returns {TiffPreviewRangeResult}
     */
    sample(counts, first, rows, step) {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        const val2 = +first;
        const val3 = +rows;
        const val4 = +step;
        const ptr0 = passArray32ToWasm0(counts, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        let ret;
        __wbg_call_guard();
        ret = wasm.tiffpreviewinput_sample(this.__wbg_ptr, ptr0, len0, val2, val3, val4);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return TiffPreviewRangeResult.__wrap(ret[0]);
    }
}
if (Symbol.dispose) TiffPreviewInput.prototype[Symbol.dispose] = TiffPreviewInput.prototype.free;

/**
 * One strip range's preview rows and the finite range of its samples.
 */
export class TiffPreviewRangeResult {
    static __wrap(ptr) {
        const obj = Object.create(TiffPreviewRangeResult.prototype);
        obj.__wbg_ptr = ptr;
        Object.defineProperty(obj, '__wbg_inst', { value: __wbg_instance_id, writable: true });

        TiffPreviewRangeResultFinalization.register(obj, { ptr, instance: __wbg_instance_id }, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        TiffPreviewRangeResultFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        __wbg_call_guard();
        if (this.__wbg_inst === __wbg_instance_id) wasm.__wbg_tiffpreviewrangeresult_free(ptr, 0);

    }
    /**
     * @returns {number}
     */
    get max() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tiffpreviewrangeresult_max(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {number}
     */
    get min() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tiffpreviewrangeresult_min(this.__wbg_ptr);
        return ret;
    }
    /**
     * One-shot: the preview samples are moved out.
     * @returns {Float32Array}
     */
    take_data() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tiffpreviewrangeresult_take_data(this.__wbg_ptr);
        var v1 = getArrayF32FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
}
if (Symbol.dispose) TiffPreviewRangeResult.prototype[Symbol.dispose] = TiffPreviewRangeResult.prototype.free;

/**
 * A TIFF source retained inside WebAssembly for repeated viewport reads.
 *
 * Taking ownership of the binding's Vec avoids a second full-source copy.
 * The retained source also reuses the current page's parsed block index.
 */
export class TiffRegionDecoder {
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        TiffRegionDecoderFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        __wbg_call_guard();
        if (this.__wbg_inst === __wbg_instance_id) wasm.__wbg_tiffregiondecoder_free(ptr, 0);

    }
    /**
     * @param {number} page_index
     * @param {number} x
     * @param {number} y
     * @param {number} width
     * @param {number} height
     * @returns {TiffRegionJs}
     */
    decode(page_index, x, y, width, height) {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tiffregiondecoder_decode(this.__wbg_ptr, page_index, x, y, width, height);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return TiffRegionJs.__wrap(ret[0]);
    }
    /**
     * Return a byte tile without widening line art to floats for display.
     * @param {number} page_index
     * @param {number} x
     * @param {number} y
     * @param {number} width
     * @param {number} height
     * @param {number} reduction
     * @returns {Uint8Array}
     */
    decode_fax_display(page_index, x, y, width, height, reduction) {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tiffregiondecoder_decode_fax_display(this.__wbg_ptr, page_index, x, y, width, height, reduction);
        if (ret[3]) {
            throw takeFromExternrefTable0(ret[2]);
        }
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * @param {Uint8Array | number[]} data
     */
    constructor(data) {
        const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        let ret;
        __wbg_call_guard();
        ret = wasm.tiffregiondecoder_new(ptr0, len0);
        this.__wbg_ptr = ret;
        Object.defineProperty(this, '__wbg_inst', { value: __wbg_instance_id, writable: true });
        TiffRegionDecoderFinalization.register(this, { ptr: ret, instance: __wbg_instance_id }, this);
        return this;
    }
}
if (Symbol.dispose) TiffRegionDecoder.prototype[Symbol.dispose] = TiffRegionDecoder.prototype.free;

/**
 * One rectangle of one page, decoded on its own.
 *
 * The cost follows the rectangle rather than the image, which is what lets a
 * viewport of a gigapixel scene be shown at full resolution. Returns an error
 * for layouts that are only decoded whole; the caller falls back to
 * `decode_tiff_page`.
 */
export class TiffRegionJs {
    static __wrap(ptr) {
        const obj = Object.create(TiffRegionJs.prototype);
        obj.__wbg_ptr = ptr;
        Object.defineProperty(obj, '__wbg_inst', { value: __wbg_instance_id, writable: true });

        TiffRegionJsFinalization.register(obj, { ptr, instance: __wbg_instance_id }, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        TiffRegionJsFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        __wbg_call_guard();
        if (this.__wbg_inst === __wbg_instance_id) wasm.__wbg_tiffregionjs_free(ptr, 0);

    }
    /**
     * @returns {number}
     */
    get bits_per_sample() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tiffregionjs_bits_per_sample(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * Strips or tiles actually read. The number a caller watches to confirm
     * the cost is following the window and not the file.
     * @returns {number}
     */
    get blocks_decoded() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tiffregionjs_blocks_decoded(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get channels() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tiffregionjs_channels(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {boolean}
     */
    get has_exact() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tiffregionjs_has_exact(this.__wbg_ptr);
        return ret !== 0;
    }
    /**
     * @returns {number}
     */
    get height() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tiffregionjs_height(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get sample_format() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tiffregionjs_sample_format(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * Moves the samples out; a second call returns an empty array, as with the
     * other decode results.
     * @returns {Float32Array}
     */
    take_data_as_f32() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tiffregionjs_take_data_as_f32(this.__wbg_ptr);
        var v1 = getArrayF32FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
    /**
     * The stored samples, as `TiffResult::take_exact_bytes`.
     * @returns {Uint8Array}
     */
    take_exact_bytes() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tiffregionjs_take_exact_bytes(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * See `core::TiffResult::take_palette_index`.
     * @returns {Uint8Array}
     */
    take_palette_index() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tiffregionjs_take_palette_index(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * @returns {number}
     */
    get width() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tiffregionjs_width(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get x() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tiffregionjs_x(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get y() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tiffregionjs_y(this.__wbg_ptr);
        return ret >>> 0;
    }
}
if (Symbol.dispose) TiffRegionJs.prototype[Symbol.dispose] = TiffRegionJs.prototype.free;

export class TiffResult {
    static __wrap(ptr) {
        const obj = Object.create(TiffResult.prototype);
        obj.__wbg_ptr = ptr;
        Object.defineProperty(obj, '__wbg_inst', { value: __wbg_instance_id, writable: true });

        TiffResultFinalization.register(obj, { ptr, instance: __wbg_instance_id }, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        TiffResultFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        __wbg_call_guard();
        if (this.__wbg_inst === __wbg_instance_id) wasm.__wbg_tiffresult_free(ptr, 0);

    }
    /**
     * @returns {string}
     */
    get all_tags_json() {
        let deferred1_0;
        let deferred1_1;
        try {
            if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
                throw new Error('Invalid stale object from previous Wasm instance');
            }
            let ret;
            __wbg_call_guard();
            ret = wasm.tiffresult_all_tags_json(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            __wbg_call_guard();
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * @returns {number}
     */
    get bits_per_sample() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tiffresult_bits_per_sample(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get channels() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tiffresult_channels(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get compression() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tiffresult_compression(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get data_len() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tiffresult_data_len(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {boolean}
     */
    get direct_decode() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tiffresult_direct_decode(this.__wbg_ptr);
        return ret !== 0;
    }
    /**
     * GeoTIFF georeferencing as JSON — the unpacked key directory's CRS plus
     * the raster-to-model transform. Empty for a TIFF that carries none.
     * @returns {string}
     */
    get geo_json() {
        let deferred1_0;
        let deferred1_1;
        try {
            if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
                throw new Error('Invalid stale object from previous Wasm instance');
            }
            let ret;
            __wbg_call_guard();
            ret = wasm.tiffresult_geo_json(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            __wbg_call_guard();
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * @returns {Float32Array}
     */
    get_data_as_f32() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tiffresult_get_data_as_f32(this.__wbg_ptr);
        var v1 = getArrayF32FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
    /**
     * @returns {Uint8Array}
     */
    get_data_bytes() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tiffresult_get_data_bytes(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * Whether `take_exact_bytes` holds the stored int32/uint32/float64
     * samples the f32 carrier rounds. Read after `take_data_as_f32`.
     * @returns {boolean}
     */
    get has_exact() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tiffresult_has_exact(this.__wbg_ptr);
        return ret !== 0;
    }
    /**
     * @returns {number}
     */
    get height() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tiffresult_height(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * See `core::TiffResult::incomplete_json`.
     * @returns {string}
     */
    get incomplete_json() {
        let deferred1_0;
        let deferred1_1;
        try {
            if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
                throw new Error('Invalid stale object from previous Wasm instance');
            }
            let ret;
            __wbg_call_guard();
            ret = wasm.tiffresult_incomplete_json(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            __wbg_call_guard();
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * @returns {number}
     */
    get max_value() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tiffresult_max_value(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {number}
     */
    get min_value() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tiffresult_min_value(this.__wbg_ptr);
        return ret;
    }
    /**
     * See `core::TiffResult::mislabeled_jpeg`.
     * @returns {boolean}
     */
    get mislabeled_jpeg() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tiffresult_mislabeled_jpeg(this.__wbg_ptr);
        return ret !== 0;
    }
    /**
     * @returns {string}
     */
    get ome_xml() {
        let deferred1_0;
        let deferred1_1;
        try {
            if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
                throw new Error('Invalid stale object from previous Wasm instance');
            }
            let ret;
            __wbg_call_guard();
            ret = wasm.tiffresult_ome_xml(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            __wbg_call_guard();
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * What the file's other images are — pages, pyramid overviews, or masks —
     * as JSON. Empty for a file with no readable directory. See
     * `formats::tiff::pages`.
     * @returns {string}
     */
    get page_directory_json() {
        let deferred1_0;
        let deferred1_1;
        try {
            if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
                throw new Error('Invalid stale object from previous Wasm instance');
            }
            let ret;
            __wbg_call_guard();
            ret = wasm.tiffresult_page_directory_json(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            __wbg_call_guard();
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * @returns {number}
     */
    get photometric_interpretation() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tiffresult_photometric_interpretation(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get planar_configuration() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tiffresult_planar_configuration(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * Channel planes of an f32 result (empty when not applicable). Read
     * before taking the data.
     * @returns {Float32Array}
     */
    planes_f32() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tiffresult_planes_f32(this.__wbg_ptr);
        var v1 = getArrayF32FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
    /**
     * Channel planes of a u8/u16 result as bytes (empty when not applicable).
     * Read before taking the data.
     * @returns {Uint8Array}
     */
    planes_u8() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tiffresult_planes_u8(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * @returns {number}
     */
    get predictor() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tiffresult_predictor(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get rows_per_strip() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tiffresult_rows_per_strip(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get sample_format() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tiffresult_sample_format(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get sample_kind() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tiffresult_sample_kind(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get strip_byte_count_max() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tiffresult_strip_byte_count_max(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {number}
     */
    get strip_byte_count_total() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tiffresult_strip_byte_count_total(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {number}
     */
    get strip_count() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tiffresult_strip_count(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {Float32Array}
     */
    take_data_as_f32() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tiffresult_take_data_as_f32(this.__wbg_ptr);
        var v1 = getArrayF32FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
    /**
     * @returns {Uint8Array}
     */
    take_data_as_u8() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tiffresult_take_data_as_u8(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * The stored samples as little-endian bytes; empty when not kept.
     * @returns {Uint8Array}
     */
    take_exact_bytes() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tiffresult_take_exact_bytes(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * See `core::TiffResult::take_palette_index`.
     * @returns {Uint8Array}
     */
    take_palette_index() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tiffresult_take_palette_index(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * @returns {number}
     */
    get tile_count() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tiffresult_tile_count(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get tile_length() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tiffresult_tile_length(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get tile_width() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tiffresult_tile_width(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get timing_convert_ms() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tiffresult_timing_convert_ms(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {number}
     */
    get timing_decode_ms() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tiffresult_timing_decode_ms(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {number}
     */
    get timing_metadata_ms() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tiffresult_timing_metadata_ms(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {number}
     */
    get timing_pack_ms() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tiffresult_timing_pack_ms(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {number}
     */
    get timing_stats_ms() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tiffresult_timing_stats_ms(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {number}
     */
    get width() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tiffresult_width(this.__wbg_ptr);
        return ret >>> 0;
    }
}
if (Symbol.dispose) TiffResult.prototype[Symbol.dispose] = TiffResult.prototype.free;

export class TiffStripMetadataJs {
    static __wrap(ptr) {
        const obj = Object.create(TiffStripMetadataJs.prototype);
        obj.__wbg_ptr = ptr;
        Object.defineProperty(obj, '__wbg_inst', { value: __wbg_instance_id, writable: true });

        TiffStripMetadataJsFinalization.register(obj, { ptr, instance: __wbg_instance_id }, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        TiffStripMetadataJsFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        __wbg_call_guard();
        if (this.__wbg_inst === __wbg_instance_id) wasm.__wbg_tiffstripmetadatajs_free(ptr, 0);

    }
    /**
     * @returns {string}
     */
    get all_tags_json() {
        let deferred1_0;
        let deferred1_1;
        try {
            if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
                throw new Error('Invalid stale object from previous Wasm instance');
            }
            let ret;
            __wbg_call_guard();
            ret = wasm.tiffstripmetadatajs_all_tags_json(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            __wbg_call_guard();
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * @returns {string}
     */
    get geo_json() {
        let deferred1_0;
        let deferred1_1;
        try {
            if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
                throw new Error('Invalid stale object from previous Wasm instance');
            }
            let ret;
            __wbg_call_guard();
            ret = wasm.tiffstripmetadatajs_geo_json(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            __wbg_call_guard();
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * @returns {boolean}
     */
    get mislabeled_jpeg() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tiffstripmetadatajs_mislabeled_jpeg(this.__wbg_ptr);
        return ret !== 0;
    }
    /**
     * @returns {string}
     */
    get ome_xml() {
        let deferred1_0;
        let deferred1_1;
        try {
            if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
                throw new Error('Invalid stale object from previous Wasm instance');
            }
            let ret;
            __wbg_call_guard();
            ret = wasm.tiffstripmetadatajs_ome_xml(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            __wbg_call_guard();
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * @returns {number}
     */
    get page_count() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tiffstripmetadatajs_page_count(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {string}
     */
    get page_directory_json() {
        let deferred1_0;
        let deferred1_1;
        try {
            if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
                throw new Error('Invalid stale object from previous Wasm instance');
            }
            let ret;
            __wbg_call_guard();
            ret = wasm.tiffstripmetadatajs_page_directory_json(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            __wbg_call_guard();
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * @returns {number}
     */
    get photometric_interpretation() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tiffstripmetadatajs_photometric_interpretation(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get rows_per_strip() {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.tiffstripmetadatajs_rows_per_strip(this.__wbg_ptr);
        return ret >>> 0;
    }
}
if (Symbol.dispose) TiffStripMetadataJs.prototype[Symbol.dispose] = TiffStripMetadataJs.prototype.free;

/**
 * Persistent NIfTI source. Take ownership of wasm-bindgen's input allocation
 * so a raw volume does not need a second full-size copy in linear memory.
 */
export class VolumeDataset {
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        VolumeDatasetFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        __wbg_call_guard();
        if (this.__wbg_inst === __wbg_instance_id) wasm.__wbg_volumedataset_free(ptr, 0);

    }
    /**
     * @param {string} options_json
     * @returns {DecodedArray}
     */
    decode(options_json) {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        const ptr0 = passStringToWasm0(options_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        let ret;
        __wbg_call_guard();
        ret = wasm.volumedataset_decode(this.__wbg_ptr, ptr0, len0);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return DecodedArray.__wrap(ret[0]);
    }
    /**
     * `options_json` matters only for a file without a header: it holds the layout.
     * @param {Uint8Array | number[]} data
     * @param {string | null} [options_json]
     */
    constructor(data, options_json) {
        let ptr0, len0, ptr1, len1;
        try {
            ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
            len0 = WASM_VECTOR_LEN;
            ptr1 = isLikeNone(options_json) ? 0 : passStringToWasm0(options_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            len1 = WASM_VECTOR_LEN;
        } catch (e) {
            if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
            if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
            throw e;
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.volumedataset_new(ptr0, len0, ptr1, len1);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        this.__wbg_ptr = ret[0];
        Object.defineProperty(this, '__wbg_inst', { value: __wbg_instance_id, writable: true });
        VolumeDatasetFinalization.register(this, { ptr: ret[0], instance: __wbg_instance_id }, this);
        return this;
    }
    /**
     * Unpack up to `length` further bytes of a large compressed volume, of
     * which `decode` unpacks only what it needs. False once all are.
     * @param {number} length
     * @returns {boolean}
     */
    unpack_more(length) {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.volumedataset_unpack_more(this.__wbg_ptr, length);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return ret[0] !== 0;
    }
}
if (Symbol.dispose) VolumeDataset.prototype[Symbol.dispose] = VolumeDataset.prototype.free;

/**
 * A Zarr folder, whose files the page reads (`media/modules/zarr-source.ts`).
 */
export class ZarrDataset {
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        ZarrDatasetFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        __wbg_call_guard();
        if (this.__wbg_inst === __wbg_instance_id) wasm.__wbg_zarrdataset_free(ptr, 0);

    }
    /**
     * The metadata of the selected plane and the size of its resolutions.
     * @param {string} options_json
     * @returns {string}
     */
    describe(options_json) {
        let deferred3_0;
        let deferred3_1;
        try {
            if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
                throw new Error('Invalid stale object from previous Wasm instance');
            }
            const ptr0 = passStringToWasm0(options_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len0 = WASM_VECTOR_LEN;
            let ret;
            __wbg_call_guard();
            ret = wasm.zarrdataset_describe(this.__wbg_ptr, ptr0, len0);
            var ptr2 = ret[0];
            var len2 = ret[1];
            if (ret[3]) {
                ptr2 = 0; len2 = 0;
                throw takeFromExternrefTable0(ret[2]);
            }
            deferred3_0 = ptr2;
            deferred3_1 = len2;
            return getStringFromWasm0(ptr2, len2);
        } finally {
            __wbg_call_guard();
            wasm.__wbindgen_free(deferred3_0, deferred3_1, 1);
        }
    }
    /**
     * `documents_json` maps the path of each metadata file to its text.
     * @param {string} documents_json
     */
    constructor(documents_json) {
        const ptr0 = passStringToWasm0(documents_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        let ret;
        __wbg_call_guard();
        ret = wasm.zarrdataset_new(ptr0, len0);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        this.__wbg_ptr = ret[0];
        Object.defineProperty(this, '__wbg_inst', { value: __wbg_instance_id, writable: true });
        ZarrDatasetFinalization.register(this, { ptr: ret[0], instance: __wbg_instance_id }, this);
        return this;
    }
    /**
     * A rectangle of the selected plane; fails with `[need-chunks]` and a
     * list of the parts of files to read first.
     * @param {string} options_json
     * @param {string} parts_json
     * @param {Uint8Array | number[]} blob
     * @returns {DecodedArray}
     */
    region(options_json, parts_json, blob) {
        if (this.__wbg_inst !== undefined && this.__wbg_inst !== __wbg_instance_id) {
            throw new Error('Invalid stale object from previous Wasm instance');
        }
        let ptr0, len0, ptr1, len1, ptr2, len2;
        try {
            ptr0 = passStringToWasm0(options_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            len0 = WASM_VECTOR_LEN;
            ptr1 = passStringToWasm0(parts_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            len1 = WASM_VECTOR_LEN;
            ptr2 = passArray8ToWasm0(blob, wasm.__wbindgen_malloc);
            len2 = WASM_VECTOR_LEN;
        } catch (e) {
            if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 1, 1); }
            if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
            if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
            throw e;
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.zarrdataset_region(this.__wbg_ptr, ptr0, len0, ptr1, len1, ptr2, len2);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return DecodedArray.__wrap(ret[0]);
    }
}
if (Symbol.dispose) ZarrDataset.prototype[Symbol.dispose] = ZarrDataset.prototype.free;

function __wbg_reset_state () {
    __wbg_instance_id++;
    cachedDataViewMemory0 = null;
    cachedFloat32ArrayMemory0 = null;
    cachedFloat64ArrayMemory0 = null;
    cachedInt32ArrayMemory0 = null;
    cachedUint16ArrayMemory0 = null;
    cachedUint32ArrayMemory0 = null;
    cachedUint8ArrayMemory0 = null;
    if (typeof numBytesDecoded !== 'undefined') numBytesDecoded = 0;
    if (typeof WASM_VECTOR_LEN !== 'undefined') WASM_VECTOR_LEN = 0;
    __wbg_reinit_scheduled = false;
    wasmInstance = new WebAssembly.Instance(wasmModule, __wbg_get_imports());
    wasm = wasmInstance.exports;
    wasm.__wbindgen_start();
}

/**
 * Apply one auto-threshold method to a 256-bin histogram. Returns a bin
 * index, or -1 on failure. Unknown method names fall back to Otsu.
 * @param {Int32Array | number[]} counts
 * @param {string} method
 * @returns {number}
 */
export function auto_threshold_bin_fast(counts, method) {
    let ptr0, len0, ptr1, len1;
    try {
        ptr0 = passArray32ToWasm0(counts, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passStringToWasm0(method, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        len1 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 4, 4); }
        throw e;
    }
    let ret;
    __wbg_call_guard();
    ret = wasm.auto_threshold_bin_fast(ptr0, len0, ptr1, len1);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return ret[0];
}

/**
 * Build the 256-bin histogram of a scalar plane. `step` subsamples for
 * interactive use (pass 1 for the full plane).
 * @param {Float32Array | number[]} plane
 * @param {number} step
 * @returns {HistogramResult}
 */
export function build_histogram_fast(plane, step) {
    const val2 = +step;
    const ptr0 = passArrayF32ToWasm0(plane, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    let ret;
    __wbg_call_guard();
    ret = wasm.build_histogram_fast(ptr0, len0, val2);
    return HistogramResult.__wrap(ret);
}

/**
 * @param {Uint8Array | number[]} blob
 * @param {Float64Array | number[]} offsets
 * @param {Uint32Array | number[]} lengths
 * @param {number} file_size
 * @returns {string}
 */
export function camera_raw_plan_ranged(blob, offsets, lengths, file_size) {
    let deferred6_0;
    let deferred6_1;
    try {
        const val4 = +file_size;
        let ptr0, len0, ptr1, len1, ptr2, len2;
        try {
            ptr0 = passArray8ToWasm0(blob, wasm.__wbindgen_malloc);
            len0 = WASM_VECTOR_LEN;
            ptr1 = passArrayF64ToWasm0(offsets, wasm.__wbindgen_malloc);
            len1 = WASM_VECTOR_LEN;
            ptr2 = passArray32ToWasm0(lengths, wasm.__wbindgen_malloc);
            len2 = WASM_VECTOR_LEN;
        } catch (e) {
            if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 4, 4); }
            if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 8, 8); }
            if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
            throw e;
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.camera_raw_plan_ranged(ptr0, len0, ptr1, len1, ptr2, len2, val4);
        var ptr5 = ret[0];
        var len5 = ret[1];
        if (ret[3]) {
            ptr5 = 0; len5 = 0;
            throw takeFromExternrefTable0(ret[2]);
        }
        deferred6_0 = ptr5;
        deferred6_1 = len5;
        return getStringFromWasm0(ptr5, len5);
    } finally {
        __wbg_call_guard();
        wasm.__wbindgen_free(deferred6_0, deferred6_1, 1);
    }
}

/**
 * Min/max/mean/std/valid & non-finite counts over a float32 raster, ported
 * from `ImageStatsCalculator.calculateFloatStats` (`extended = false`) and
 * `.calculateExtendedStats` (`extended = true`) in
 * `media/modules/normalization-helper.ts`. `extended` only changes the
 * "no valid samples" min/max fallback (+/-Infinity vs NaN) — every other
 * field is always computed. See `pipeline::stats::compute_image_stats_f32_impl`
 * for the exact non-finite-handling semantics this must stay bit-identical
 * to (CLAUDE.md's `!Number.isFinite()` rule).
 * @param {Float32Array | number[]} data
 * @param {number} width
 * @param {number} height
 * @param {number} channels
 * @param {boolean} extended
 * @returns {ImageStats}
 */
export function compute_image_stats_f32(data, width, height, channels, extended) {
    const val2 = +width;
    const val3 = +height;
    const val4 = +channels;
    const val5 = +extended;
    const ptr0 = passArrayF32ToWasm0(data, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    let ret;
    __wbg_call_guard();
    ret = wasm.compute_image_stats_f32(ptr0, len0, val2, val3, val4, val5);
    return ImageStats.__wrap(ret);
}

/**
 * Min/max/mean/std over a uint16 raster. See `compute_image_stats_u8`.
 * @param {Uint16Array | number[]} data
 * @param {number} width
 * @param {number} height
 * @param {number} channels
 * @param {boolean} rgb_as_24bit
 * @returns {ImageStats}
 */
export function compute_image_stats_u16(data, width, height, channels, rgb_as_24bit) {
    const val2 = +width;
    const val3 = +height;
    const val4 = +channels;
    const val5 = +rgb_as_24bit;
    const ptr0 = passArray16ToWasm0(data, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    let ret;
    __wbg_call_guard();
    ret = wasm.compute_image_stats_u16(ptr0, len0, val2, val3, val4, val5);
    return ImageStats.__wrap(ret);
}

/**
 * Min/max/mean/std over a uint8 raster, ported from
 * `ImageStatsCalculator.calculateIntegerStats`. `rgb_as_24bit` packs the
 * first three channels into one 24-bit value (see
 * `pipeline::stats::compute_image_stats_uint_impl`); it only takes effect
 * when `channels >= 3`, matching the TS guard.
 * @param {Uint8Array | number[]} data
 * @param {number} width
 * @param {number} height
 * @param {number} channels
 * @param {boolean} rgb_as_24bit
 * @returns {ImageStats}
 */
export function compute_image_stats_u8(data, width, height, channels, rgb_as_24bit) {
    const val2 = +width;
    const val3 = +height;
    const val4 = +channels;
    const val5 = +rgb_as_24bit;
    const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    let ret;
    __wbg_call_guard();
    ret = wasm.compute_image_stats_u8(ptr0, len0, val2, val3, val4, val5);
    return ImageStats.__wrap(ret);
}

/**
 * @param {Float32Array | number[]} plane
 * @param {number} width
 * @param {number} height
 * @param {number} histogram_min
 * @param {number} histogram_max
 * @param {number} samples
 * @param {number} max_pixels
 * @param {boolean} dark_background
 * @returns {StabilityCurveResult}
 */
export function compute_stability_curve_fast(plane, width, height, histogram_min, histogram_max, samples, max_pixels, dark_background) {
    const val2 = +width;
    const val3 = +height;
    const val4 = +histogram_min;
    const val5 = +histogram_max;
    const val6 = +samples;
    const val7 = +max_pixels;
    const val8 = +dark_background;
    const ptr0 = passArrayF32ToWasm0(plane, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    let ret;
    __wbg_call_guard();
    ret = wasm.compute_stability_curve_fast(ptr0, len0, val2, val3, val4, val5, val6, val7, val8);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return StabilityCurveResult.__wrap(ret[0]);
}

/**
 * See `core::czi_attachments`.
 * @param {Uint8Array | number[]} segment
 * @returns {string}
 */
export function czi_attachments(segment) {
    let deferred3_0;
    let deferred3_1;
    try {
        const ptr0 = passArray8ToWasm0(segment, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        let ret;
        __wbg_call_guard();
        ret = wasm.czi_attachments(ptr0, len0);
        var ptr2 = ret[0];
        var len2 = ret[1];
        if (ret[3]) {
            ptr2 = 0; len2 = 0;
            throw takeFromExternrefTable0(ret[2]);
        }
        deferred3_0 = ptr2;
        deferred3_1 = len2;
        return getStringFromWasm0(ptr2, len2);
    } finally {
        __wbg_call_guard();
        wasm.__wbindgen_free(deferred3_0, deferred3_1, 1);
    }
}

/**
 * @param {Uint8Array | number[]} head
 * @returns {string}
 */
export function czi_header(head) {
    let deferred3_0;
    let deferred3_1;
    try {
        const ptr0 = passArray8ToWasm0(head, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        let ret;
        __wbg_call_guard();
        ret = wasm.czi_header(ptr0, len0);
        var ptr2 = ret[0];
        var len2 = ret[1];
        if (ret[3]) {
            ptr2 = 0; len2 = 0;
            throw takeFromExternrefTable0(ret[2]);
        }
        deferred3_0 = ptr2;
        deferred3_1 = len2;
        return getStringFromWasm0(ptr2, len2);
    } finally {
        __wbg_call_guard();
        wasm.__wbindgen_free(deferred3_0, deferred3_1, 1);
    }
}

/**
 * @param {Uint8Array | number[]} directory
 * @param {Uint8Array | number[]} metadata
 * @param {string} options_json
 * @returns {string}
 */
export function czi_layout(directory, metadata, options_json) {
    let deferred5_0;
    let deferred5_1;
    try {
        let ptr0, len0, ptr1, len1, ptr2, len2;
        try {
            ptr0 = passArray8ToWasm0(directory, wasm.__wbindgen_malloc);
            len0 = WASM_VECTOR_LEN;
            ptr1 = passArray8ToWasm0(metadata, wasm.__wbindgen_malloc);
            len1 = WASM_VECTOR_LEN;
            ptr2 = passStringToWasm0(options_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            len2 = WASM_VECTOR_LEN;
        } catch (e) {
            if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 1, 1); }
            if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
            if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
            throw e;
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.czi_layout(ptr0, len0, ptr1, len1, ptr2, len2);
        var ptr4 = ret[0];
        var len4 = ret[1];
        if (ret[3]) {
            ptr4 = 0; len4 = 0;
            throw takeFromExternrefTable0(ret[2]);
        }
        deferred5_0 = ptr4;
        deferred5_1 = len4;
        return getStringFromWasm0(ptr4, len4);
    } finally {
        __wbg_call_guard();
        wasm.__wbindgen_free(deferred5_0, deferred5_1, 1);
    }
}

/**
 * @param {Uint8Array | number[]} directory
 * @param {string} options_json
 * @returns {string}
 */
export function czi_region_plan(directory, options_json) {
    let deferred4_0;
    let deferred4_1;
    try {
        let ptr0, len0, ptr1, len1;
        try {
            ptr0 = passArray8ToWasm0(directory, wasm.__wbindgen_malloc);
            len0 = WASM_VECTOR_LEN;
            ptr1 = passStringToWasm0(options_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            len1 = WASM_VECTOR_LEN;
        } catch (e) {
            if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
            if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
            throw e;
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.czi_region_plan(ptr0, len0, ptr1, len1);
        var ptr3 = ret[0];
        var len3 = ret[1];
        if (ret[3]) {
            ptr3 = 0; len3 = 0;
            throw takeFromExternrefTable0(ret[2]);
        }
        deferred4_0 = ptr3;
        deferred4_1 = len3;
        return getStringFromWasm0(ptr3, len3);
    } finally {
        __wbg_call_guard();
        wasm.__wbindgen_free(deferred4_0, deferred4_1, 1);
    }
}

/**
 * @param {Uint8Array | number[]} data
 * @returns {RgbaRasterResult}
 */
export function decode_bmp_rgba(data) {
    const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    let ret;
    __wbg_call_guard();
    ret = wasm.decode_bmp_rgba(ptr0, len0);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return RgbaRasterResult.__wrap(ret[0]);
}

/**
 * @param {Uint8Array | number[]} data
 * @param {string} options_json
 * @returns {DecodedArray}
 */
export function decode_czi_fast(data, options_json) {
    let ptr0, len0, ptr1, len1;
    try {
        ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passStringToWasm0(options_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        len1 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
        throw e;
    }
    let ret;
    __wbg_call_guard();
    ret = wasm.decode_czi_fast(ptr0, len0, ptr1, len1);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return DecodedArray.__wrap(ret[0]);
}

/**
 * @param {Uint8Array | number[]} directory
 * @param {string} options_json
 * @param {Uint8Array | number[]} blob
 * @param {Uint32Array | number[]} offsets
 * @returns {DecodedArray}
 */
export function decode_czi_region(directory, options_json, blob, offsets) {
    let ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3;
    try {
        ptr0 = passArray8ToWasm0(directory, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passStringToWasm0(options_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        len1 = WASM_VECTOR_LEN;
        ptr2 = passArray8ToWasm0(blob, wasm.__wbindgen_malloc);
        len2 = WASM_VECTOR_LEN;
        ptr3 = passArray32ToWasm0(offsets, wasm.__wbindgen_malloc);
        len3 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr3) { wasm.__wbindgen_free(ptr3, len3 * 4, 4); }
        if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 1, 1); }
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
        throw e;
    }
    let ret;
    __wbg_call_guard();
    ret = wasm.decode_czi_region(ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return DecodedArray.__wrap(ret[0]);
}

/**
 * @param {string} options_json
 * @param {Uint8Array | number[]} blob
 * @returns {CziTile}
 */
export function decode_czi_tile(options_json, blob) {
    let ptr0, len0, ptr1, len1;
    try {
        ptr0 = passStringToWasm0(options_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArray8ToWasm0(blob, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
        throw e;
    }
    let ret;
    __wbg_call_guard();
    ret = wasm.decode_czi_tile(ptr0, len0, ptr1, len1);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return CziTile.__wrap(ret[0]);
}

/**
 * @param {Uint8Array | number[]} data
 * @param {number} frame_index
 * @returns {DecodedArray}
 */
export function decode_dicom_fast(data, frame_index) {
    const val2 = +frame_index;
    const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    let ret;
    __wbg_call_guard();
    ret = wasm.decode_dicom_fast(ptr0, len0, val2);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return DecodedArray.__wrap(ret[0]);
}

/**
 * Finish such a frame from every worker's share, concatenated in `part`
 * order; the result equals `decode_dicom_fast`'s. Codec module only.
 * @param {Uint8Array | number[]} header
 * @param {Uint8Array | number[]} codestream
 * @param {number} frame_index
 * @param {Float32Array | number[]} coefficients
 * @param {Uint32Array | number[]} part_lengths
 * @returns {DecodedArray}
 */
export function decode_dicom_from_parts(header, codestream, frame_index, coefficients, part_lengths) {
    const val5 = +frame_index;
    let ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3;
    try {
        ptr0 = passArray8ToWasm0(header, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArray8ToWasm0(codestream, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
        ptr2 = passArrayF32ToWasm0(coefficients, wasm.__wbindgen_malloc);
        len2 = WASM_VECTOR_LEN;
        ptr3 = passArray32ToWasm0(part_lengths, wasm.__wbindgen_malloc);
        len3 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr3) { wasm.__wbindgen_free(ptr3, len3 * 4, 4); }
        if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 4, 4); }
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
        throw e;
    }
    let ret;
    __wbg_call_guard();
    ret = wasm.decode_dicom_from_parts(ptr0, len0, ptr1, len1, val5, ptr2, len2, ptr3, len3);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return DecodedArray.__wrap(ret[0]);
}

/**
 * `decode_dicom_fast` on a partially read file; see `decode_nd2_ranged`.
 * @param {Uint8Array | number[]} blob
 * @param {Float64Array | number[]} offsets
 * @param {Uint32Array | number[]} lengths
 * @param {number} file_size
 * @param {string} options_json
 * @returns {DecodedArray}
 */
export function decode_dicom_ranged(blob, offsets, lengths, file_size, options_json) {
    const val5 = +file_size;
    let ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3;
    try {
        ptr0 = passArray8ToWasm0(blob, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArrayF64ToWasm0(offsets, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
        ptr2 = passArray32ToWasm0(lengths, wasm.__wbindgen_malloc);
        len2 = WASM_VECTOR_LEN;
        ptr3 = passStringToWasm0(options_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        len3 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr3) { wasm.__wbindgen_free(ptr3, len3 * 1, 1); }
        if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 4, 4); }
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 8, 8); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
        throw e;
    }
    let ret;
    __wbg_call_guard();
    ret = wasm.decode_dicom_ranged(ptr0, len0, ptr1, len1, ptr2, len2, val5, ptr3, len3);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return DecodedArray.__wrap(ret[0]);
}

/**
 * Consecutive scanline blocks of a PIZ, RLE, ZIP1, PXR24 or B44 EXR,
 * decompressed by the `exr` crate's block decoder and shown as
 * `decode_exr_zip_f32_blocks_selected` shows ZIP16 blocks.
 *
 * # Errors
 *
 * Malformed blocks, blocks out of order, or a selection outside the channels.
 * @param {Uint8Array | number[]} header
 * @param {Uint8Array | number[]} blob
 * @param {Uint32Array | number[]} counts
 * @param {Int32Array | number[]} y_coordinates
 * @param {number} width
 * @param {Uint32Array | number[]} kinds
 * @param {Int32Array | number[]} selection
 * @returns {F32RangeResult}
 */
export function decode_exr_blocks_selected(header, blob, counts, y_coordinates, width, kinds, selection) {
    const val7 = +width;
    let ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4, ptr5, len5;
    try {
        ptr0 = passArray8ToWasm0(header, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArray8ToWasm0(blob, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
        ptr2 = passArray32ToWasm0(counts, wasm.__wbindgen_malloc);
        len2 = WASM_VECTOR_LEN;
        ptr3 = passArray32ToWasm0(y_coordinates, wasm.__wbindgen_malloc);
        len3 = WASM_VECTOR_LEN;
        ptr4 = passArray32ToWasm0(kinds, wasm.__wbindgen_malloc);
        len4 = WASM_VECTOR_LEN;
        ptr5 = passArray32ToWasm0(selection, wasm.__wbindgen_malloc);
        len5 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr5) { wasm.__wbindgen_free(ptr5, len5 * 4, 4); }
        if (ptr4) { wasm.__wbindgen_free(ptr4, len4 * 4, 4); }
        if (ptr3) { wasm.__wbindgen_free(ptr3, len3 * 4, 4); }
        if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 4, 4); }
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
        throw e;
    }
    let ret;
    __wbg_call_guard();
    ret = wasm.decode_exr_blocks_selected(ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, val7, ptr4, len4, ptr5, len5);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return F32RangeResult.__wrap(ret[0]);
}

/**
 * `decode_exr_planar_fast` (or, without `planar`, `decode_exr_fast`) showing
 * channel group `group` of the result's "Channels" selector, or the group
 * labelled `label` when the file has one ("" for none).
 * @param {Uint8Array | number[]} data
 * @param {number} group
 * @param {string} label
 * @param {boolean} planar
 * @returns {ExrResult}
 */
export function decode_exr_channels(data, group, label, planar) {
    const val3 = +group;
    const val4 = +planar;
    let ptr0, len0, ptr1, len1;
    try {
        ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passStringToWasm0(label, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        len1 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
        throw e;
    }
    let ret;
    __wbg_call_guard();
    ret = wasm.decode_exr_channels(ptr0, len0, val3, ptr1, len1, val4);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return ExrResult.__wrap(ret[0]);
}

/**
 * @param {Uint8Array | number[]} data
 * @returns {ExrResult}
 */
export function decode_exr_fast(data) {
    const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    let ret;
    __wbg_call_guard();
    ret = wasm.decode_exr_fast(ptr0, len0);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return ExrResult.__wrap(ret[0]);
}

/**
 * `decode_exr_fast` that leaves a multi-channel image planar, for the
 * caller to interleave in bands with `pack_pixels`.
 * @param {Uint8Array | number[]} data
 * @returns {ExrResult}
 */
export function decode_exr_planar_fast(data) {
    const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    let ret;
    __wbg_call_guard();
    ret = wasm.decode_exr_planar_fast(ptr0, len0);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return ExrResult.__wrap(ret[0]);
}

/**
 * @param {Uint8Array | number[]} blob
 * @param {Uint32Array | number[]} counts
 * @param {Uint32Array | number[]} rows
 * @param {number} width
 * @returns {Uint8Array}
 */
export function decode_exr_zip_f32_blocks(blob, counts, rows, width) {
    const val4 = +width;
    let ptr0, len0, ptr1, len1, ptr2, len2;
    try {
        ptr0 = passArray8ToWasm0(blob, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArray32ToWasm0(counts, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
        ptr2 = passArray32ToWasm0(rows, wasm.__wbindgen_malloc);
        len2 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 4, 4); }
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 4, 4); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
        throw e;
    }
    let ret;
    __wbg_call_guard();
    ret = wasm.decode_exr_zip_f32_blocks(ptr0, len0, ptr1, len1, ptr2, len2, val4);
    if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
    }
    var v5 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
    return v5;
}

/**
 * # Errors
 *
 * Malformed or truncated blocks, or a selection outside the channels.
 * @param {Uint8Array | number[]} blob
 * @param {Uint32Array | number[]} counts
 * @param {Uint32Array | number[]} rows
 * @param {number} width
 * @param {Uint32Array | number[]} kinds
 * @param {Int32Array | number[]} selection
 * @returns {F32RangeResult}
 */
export function decode_exr_zip_f32_blocks_selected(blob, counts, rows, width, kinds, selection) {
    const val6 = +width;
    let ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4;
    try {
        ptr0 = passArray8ToWasm0(blob, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArray32ToWasm0(counts, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
        ptr2 = passArray32ToWasm0(rows, wasm.__wbindgen_malloc);
        len2 = WASM_VECTOR_LEN;
        ptr3 = passArray32ToWasm0(kinds, wasm.__wbindgen_malloc);
        len3 = WASM_VECTOR_LEN;
        ptr4 = passArray32ToWasm0(selection, wasm.__wbindgen_malloc);
        len4 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr4) { wasm.__wbindgen_free(ptr4, len4 * 4, 4); }
        if (ptr3) { wasm.__wbindgen_free(ptr3, len3 * 4, 4); }
        if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 4, 4); }
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 4, 4); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
        throw e;
    }
    let ret;
    __wbg_call_guard();
    ret = wasm.decode_exr_zip_f32_blocks_selected(ptr0, len0, ptr1, len1, ptr2, len2, val6, ptr3, len3, ptr4, len4);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return F32RangeResult.__wrap(ret[0]);
}

/**
 * # Errors
 *
 * Malformed or truncated blocks, as a JavaScript string.
 * @param {Uint8Array | number[]} blob
 * @param {Uint32Array | number[]} counts
 * @param {Uint32Array | number[]} rows
 * @param {number} width
 * @returns {RawRangeResult}
 */
export function decode_exr_zip_f32_blocks_stats(blob, counts, rows, width) {
    const val4 = +width;
    let ptr0, len0, ptr1, len1, ptr2, len2;
    try {
        ptr0 = passArray8ToWasm0(blob, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArray32ToWasm0(counts, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
        ptr2 = passArray32ToWasm0(rows, wasm.__wbindgen_malloc);
        len2 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 4, 4); }
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 4, 4); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
        throw e;
    }
    let ret;
    __wbg_call_guard();
    ret = wasm.decode_exr_zip_f32_blocks_stats(ptr0, len0, ptr1, len1, ptr2, len2, val4);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return RawRangeResult.__wrap(ret[0]);
}

/**
 * @param {Uint8Array | number[]} data
 * @returns {DecodedArray}
 */
export function decode_fits_fast(data) {
    const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    let ret;
    __wbg_call_guard();
    ret = wasm.decode_fits_fast(ptr0, len0);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return DecodedArray.__wrap(ret[0]);
}

/**
 * A FITS cube's plane: `{"indices":{"Axis 3":k,...}}`.
 * @param {Uint8Array | number[]} data
 * @param {string} options_json
 * @returns {DecodedArray}
 */
export function decode_fits_plane(data, options_json) {
    let ptr0, len0, ptr1, len1;
    try {
        ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passStringToWasm0(options_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        len1 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
        throw e;
    }
    let ret;
    __wbg_call_guard();
    ret = wasm.decode_fits_plane(ptr0, len0, ptr1, len1);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return DecodedArray.__wrap(ret[0]);
}

/**
 * @param {Uint8Array | number[]} blob
 * @param {Float64Array | number[]} offsets
 * @param {Uint32Array | number[]} lengths
 * @param {number} file_size
 * @param {string} options_json
 * @returns {DecodedArray}
 */
export function decode_fits_ranged(blob, offsets, lengths, file_size, options_json) {
    const val5 = +file_size;
    let ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3;
    try {
        ptr0 = passArray8ToWasm0(blob, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArrayF64ToWasm0(offsets, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
        ptr2 = passArray32ToWasm0(lengths, wasm.__wbindgen_malloc);
        len2 = WASM_VECTOR_LEN;
        ptr3 = passStringToWasm0(options_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        len3 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr3) { wasm.__wbindgen_free(ptr3, len3 * 1, 1); }
        if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 4, 4); }
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 8, 8); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
        throw e;
    }
    let ret;
    __wbg_call_guard();
    ret = wasm.decode_fits_ranged(ptr0, len0, ptr1, len1, ptr2, len2, val5, ptr3, len3);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return DecodedArray.__wrap(ret[0]);
}

/**
 * @param {Uint8Array | number[]} data
 * @returns {HdrResult}
 */
export function decode_hdr_fast(data) {
    const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    let ret;
    __wbg_call_guard();
    ret = wasm.decode_hdr_fast(ptr0, len0);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return HdrResult.__wrap(ret[0]);
}

/**
 * # Errors
 *
 * Malformed or truncated scanlines.
 * @param {Uint8Array | number[]} blob
 * @param {number} width
 * @param {number} rows
 * @returns {RawRangeResult}
 */
export function decode_hdr_rgbe_rows(blob, width, rows) {
    const val2 = +width;
    const val3 = +rows;
    const ptr0 = passArray8ToWasm0(blob, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    let ret;
    __wbg_call_guard();
    ret = wasm.decode_hdr_rgbe_rows(ptr0, len0, val2, val3);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return RawRangeResult.__wrap(ret[0]);
}

/**
 * # Errors
 *
 * Malformed or truncated scanlines.
 * @param {Uint8Array | number[]} blob
 * @param {number} width
 * @param {number} rows
 * @returns {Float32Array}
 */
export function decode_hdr_rows(blob, width, rows) {
    const val2 = +width;
    const val3 = +rows;
    const ptr0 = passArray8ToWasm0(blob, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    let ret;
    __wbg_call_guard();
    ret = wasm.decode_hdr_rows(ptr0, len0, val2, val3);
    if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
    }
    var v4 = getArrayF32FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
    return v4;
}

/**
 * Decode one picture of an icon, the largest without `index`. `describe`
 * first receives its index and the names of all pictures, one per line.
 * @param {Uint8Array | number[]} data
 * @param {number | null | undefined} index
 * @param {Function} describe
 * @returns {RgbaRasterResult}
 */
export function decode_icon(data, index, describe) {
    const val2 = +(isLikeNone(index) ? Number.MAX_SAFE_INTEGER : (index) >>> 0);
    const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    let ret;
    __wbg_call_guard();
    ret = wasm.decode_icon(ptr0, len0, val2, describe);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return RgbaRasterResult.__wrap(ret[0]);
}

/**
 * Standalone JPEG 2000 (`.jp2`, `.jpf`, `.jpx`, `.j2k`, `.j2c`, `.jpc`). The
 * TIFF path decodes the same codestream under compression 34712; this reads
 * the geometry and precision off the codestream itself, there being no TIFF
 * tags to describe them.
 *
 * Present only in the codec module, for the same reason as JPEG XR above: no
 * format in the core build needs the JPEG 2000 decoder.
 * @param {Uint8Array | number[]} data
 * @param {number | null} [view]
 * @returns {DecodedArray}
 */
export function decode_jpeg2000_fast(data, view) {
    const val2 = +(isLikeNone(view) ? Number.MAX_SAFE_INTEGER : (view) >>> 0);
    const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    let ret;
    __wbg_call_guard();
    ret = wasm.decode_jpeg2000_fast(ptr0, len0, val2);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return DecodedArray.__wrap(ret[0]);
}

/**
 * Finish a JPEG 2000 decode from every worker's share, concatenated in
 * `part` order; the result equals `decode_jpeg2000_fast`'s.
 * @param {Uint8Array | number[]} data
 * @param {Float32Array | number[]} coefficients
 * @param {Uint32Array | number[]} part_lengths
 * @param {number | null} [view]
 * @param {number | null} [reduction]
 * @returns {DecodedArray}
 */
export function decode_jpeg2000_from_parts(data, coefficients, part_lengths, view, reduction) {
    const val4 = +(isLikeNone(view) ? Number.MAX_SAFE_INTEGER : (view) >>> 0);
    const val5 = +(isLikeNone(reduction) ? 0xFFFFFF : reduction);
    let ptr0, len0, ptr1, len1, ptr2, len2;
    try {
        ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArrayF32ToWasm0(coefficients, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
        ptr2 = passArray32ToWasm0(part_lengths, wasm.__wbindgen_malloc);
        len2 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 4, 4); }
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 4, 4); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
        throw e;
    }
    let ret;
    __wbg_call_guard();
    ret = wasm.decode_jpeg2000_from_parts(ptr0, len0, ptr1, len1, ptr2, len2, val4, val5);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return DecodedArray.__wrap(ret[0]);
}

/**
 * @param {Uint8Array | number[]} data
 * @returns {JpegResult}
 */
export function decode_jpeg_fast(data) {
    const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    let ret;
    __wbg_call_guard();
    ret = wasm.decode_jpeg_fast(ptr0, len0);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return JpegResult.__wrap(ret[0]);
}

/**
 * Standalone lossless JPEG. The core build reports `[external-codec:…]`;
 * the heavy-codec build decodes it.
 * @param {Uint8Array | number[]} data
 * @returns {DecodedArray}
 */
export function decode_jpeg_lossless_fast(data) {
    const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    let ret;
    __wbg_call_guard();
    ret = wasm.decode_jpeg_lossless_fast(ptr0, len0);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return DecodedArray.__wrap(ret[0]);
}

/**
 * The stored samples of a grey (1 channel) or colour (3) JPEG.
 * @param {Uint8Array | number[]} data
 * @param {number} channels
 * @returns {JpegResult}
 */
export function decode_jpeg_samples(data, channels) {
    const val2 = +channels;
    const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    let ret;
    __wbg_call_guard();
    ret = wasm.decode_jpeg_samples(ptr0, len0, val2);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return JpegResult.__wrap(ret[0]);
}

/**
 * Standalone JPEG XR (`.jxr`, `.wdp`, `.hdp`). The TIFF path decodes the same
 * codestream under compression 34934; this reads the pixel format off the
 * codestream itself, there being no TIFF tags to describe it.
 *
 * Present only in the codec module: the decoder is 189 KiB and no other
 * format in the core build needs it.
 * @param {Uint8Array | number[]} data
 * @returns {DecodedArray}
 */
export function decode_jpegxr_fast(data) {
    const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    let ret;
    __wbg_call_guard();
    ret = wasm.decode_jpegxr_fast(ptr0, len0);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return DecodedArray.__wrap(ret[0]);
}

/**
 * @param {Uint8Array | number[]} data
 * @param {string} options_json
 * @returns {DecodedArray}
 */
export function decode_lif_fast(data, options_json) {
    let ptr0, len0, ptr1, len1;
    try {
        ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passStringToWasm0(options_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        len1 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
        throw e;
    }
    let ret;
    __wbg_call_guard();
    ret = wasm.decode_lif_fast(ptr0, len0, ptr1, len1);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return DecodedArray.__wrap(ret[0]);
}

/**
 * @param {Uint8Array | number[]} blob
 * @param {Float64Array | number[]} offsets
 * @param {Uint32Array | number[]} lengths
 * @param {number} file_size
 * @param {string} options_json
 * @returns {DecodedArray}
 */
export function decode_lif_ranged(blob, offsets, lengths, file_size, options_json) {
    const val5 = +file_size;
    let ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3;
    try {
        ptr0 = passArray8ToWasm0(blob, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArrayF64ToWasm0(offsets, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
        ptr2 = passArray32ToWasm0(lengths, wasm.__wbindgen_malloc);
        len2 = WASM_VECTOR_LEN;
        ptr3 = passStringToWasm0(options_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        len3 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr3) { wasm.__wbindgen_free(ptr3, len3 * 1, 1); }
        if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 4, 4); }
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 8, 8); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
        throw e;
    }
    let ret;
    __wbg_call_guard();
    ret = wasm.decode_lif_ranged(ptr0, len0, ptr1, len1, ptr2, len2, val5, ptr3, len3);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return DecodedArray.__wrap(ret[0]);
}

/**
 * @param {Uint8Array | number[]} data
 * @param {string} options_json
 * @returns {DecodedArray}
 */
export function decode_nd2_fast(data, options_json) {
    let ptr0, len0, ptr1, len1;
    try {
        ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passStringToWasm0(options_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        len1 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
        throw e;
    }
    let ret;
    __wbg_call_guard();
    ret = wasm.decode_nd2_fast(ptr0, len0, ptr1, len1);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return DecodedArray.__wrap(ret[0]);
}

/**
 * @param {Uint8Array | number[]} blob
 * @param {Float64Array | number[]} offsets
 * @param {Uint32Array | number[]} lengths
 * @param {number} file_size
 * @param {string} options_json
 * @returns {DecodedArray}
 */
export function decode_nd2_ranged(blob, offsets, lengths, file_size, options_json) {
    const val5 = +file_size;
    let ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3;
    try {
        ptr0 = passArray8ToWasm0(blob, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArrayF64ToWasm0(offsets, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
        ptr2 = passArray32ToWasm0(lengths, wasm.__wbindgen_malloc);
        len2 = WASM_VECTOR_LEN;
        ptr3 = passStringToWasm0(options_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        len3 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr3) { wasm.__wbindgen_free(ptr3, len3 * 1, 1); }
        if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 4, 4); }
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 8, 8); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
        throw e;
    }
    let ret;
    __wbg_call_guard();
    ret = wasm.decode_nd2_ranged(ptr0, len0, ptr1, len1, ptr2, len2, val5, ptr3, len3);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return DecodedArray.__wrap(ret[0]);
}

/**
 * @param {Uint8Array | number[]} data
 * @param {string} options_json
 * @returns {DecodedArray}
 */
export function decode_netcdf_fast(data, options_json) {
    let ptr0, len0, ptr1, len1;
    try {
        ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passStringToWasm0(options_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        len1 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
        throw e;
    }
    let ret;
    __wbg_call_guard();
    ret = wasm.decode_netcdf_fast(ptr0, len0, ptr1, len1);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return DecodedArray.__wrap(ret[0]);
}

/**
 * `decode_netcdf_fast` on a partially read file; see `decode_nd2_ranged`.
 * @param {Uint8Array | number[]} blob
 * @param {Float64Array | number[]} offsets
 * @param {Uint32Array | number[]} lengths
 * @param {number} file_size
 * @param {string} options_json
 * @returns {DecodedArray}
 */
export function decode_netcdf_ranged(blob, offsets, lengths, file_size, options_json) {
    const val5 = +file_size;
    let ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3;
    try {
        ptr0 = passArray8ToWasm0(blob, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArrayF64ToWasm0(offsets, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
        ptr2 = passArray32ToWasm0(lengths, wasm.__wbindgen_malloc);
        len2 = WASM_VECTOR_LEN;
        ptr3 = passStringToWasm0(options_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        len3 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr3) { wasm.__wbindgen_free(ptr3, len3 * 1, 1); }
        if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 4, 4); }
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 8, 8); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
        throw e;
    }
    let ret;
    __wbg_call_guard();
    ret = wasm.decode_netcdf_ranged(ptr0, len0, ptr1, len1, ptr2, len2, val5, ptr3, len3);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return DecodedArray.__wrap(ret[0]);
}

/**
 * @param {Uint8Array | number[]} data
 * @returns {DecodedArray}
 */
export function decode_npy_display_fast(data) {
    const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    let ret;
    __wbg_call_guard();
    ret = wasm.decode_npy_display_fast(ptr0, len0);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return DecodedArray.__wrap(ret[0]);
}

/**
 * @param {Uint8Array | number[]} data
 * @returns {DecodedArray}
 */
export function decode_npy_fast(data) {
    const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    let ret;
    __wbg_call_guard();
    ret = wasm.decode_npy_fast(ptr0, len0);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return DecodedArray.__wrap(ret[0]);
}

/**
 * @param {Uint8Array | number[]} blob
 * @param {Float64Array | number[]} offsets
 * @param {Uint32Array | number[]} lengths
 * @param {number} file_size
 * @param {string} options_json
 * @returns {DecodedArray}
 */
export function decode_npy_ranged(blob, offsets, lengths, file_size, options_json) {
    const val5 = +file_size;
    let ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3;
    try {
        ptr0 = passArray8ToWasm0(blob, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArrayF64ToWasm0(offsets, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
        ptr2 = passArray32ToWasm0(lengths, wasm.__wbindgen_malloc);
        len2 = WASM_VECTOR_LEN;
        ptr3 = passStringToWasm0(options_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        len3 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr3) { wasm.__wbindgen_free(ptr3, len3 * 1, 1); }
        if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 4, 4); }
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 8, 8); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
        throw e;
    }
    let ret;
    __wbg_call_guard();
    ret = wasm.decode_npy_ranged(ptr0, len0, ptr1, len1, ptr2, len2, val5, ptr3, len3);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return DecodedArray.__wrap(ret[0]);
}

/**
 * @param {Uint8Array | number[]} data
 * @param {string} options_json
 * @returns {DecodedArray}
 */
export function decode_numpy_selected(data, options_json) {
    let ptr0, len0, ptr1, len1;
    try {
        ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passStringToWasm0(options_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        len1 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
        throw e;
    }
    let ret;
    __wbg_call_guard();
    ret = wasm.decode_numpy_selected(ptr0, len0, ptr1, len1);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return DecodedArray.__wrap(ret[0]);
}

/**
 * @param {Uint8Array | number[]} data
 * @param {boolean} top_down
 * @returns {DecodedArray}
 */
export function decode_pfm_display_fast(data, top_down) {
    const val2 = +top_down;
    const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    let ret;
    __wbg_call_guard();
    ret = wasm.decode_pfm_display_fast(ptr0, len0, val2);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return DecodedArray.__wrap(ret[0]);
}

/**
 * @param {Uint8Array | number[]} data
 * @param {boolean} top_down
 * @returns {DecodedArray}
 */
export function decode_pfm_fast(data, top_down) {
    const val2 = +top_down;
    const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    let ret;
    __wbg_call_guard();
    ret = wasm.decode_pfm_fast(ptr0, len0, val2);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return DecodedArray.__wrap(ret[0]);
}

/**
 * @param {Uint8Array | number[]} data
 * @returns {PngResult}
 */
export function decode_png16_fast(data) {
    const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    let ret;
    __wbg_call_guard();
    ret = wasm.decode_png16_fast(ptr0, len0);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return PngResult.__wrap(ret[0]);
}

/**
 * [`decode_png16_fast`] written straight into JavaScript memory: after the
 * header, `allocate(width, height, channels, colorType)` returns a
 * `Uint16Array` of `width * height * channels` samples, which is filled a
 * band of rows at a time. The image is never held in this heap as a whole,
 * nor copied out of it afterwards. Returns how many rows the file holds; the
 * rest of the array is left alone. `undefined`, without calling `allocate`, is a PNG this cannot stream; decode that with
 * [`decode_png16_fast`].
 *
 * # Errors
 *
 * As [`decode_png16_fast`], or when `allocate` throws or returns no
 * large enough `Uint16Array`.
 * @param {Uint8Array | number[]} data
 * @param {Function} allocate
 * @returns {number | undefined}
 */
export function decode_png16_into(data, allocate) {
    const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    let ret;
    __wbg_call_guard();
    ret = wasm.decode_png16_into(ptr0, len0, allocate);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return ret[0] === Number.MAX_SAFE_INTEGER ? undefined : ret[0];
}

/**
 * As [`decode_png16_into`], for an 8-bit PNG and a `Uint8Array`.
 *
 * # Errors
 *
 * As [`decode_png16_into`].
 * @param {Uint8Array | number[]} data
 * @param {Function} allocate
 * @returns {number | undefined}
 */
export function decode_png8_into(data, allocate) {
    const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    let ret;
    __wbg_call_guard();
    ret = wasm.decode_png8_into(ptr0, len0, allocate);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return ret[0] === Number.MAX_SAFE_INTEGER ? undefined : ret[0];
}

/**
 * # Errors
 * Returns an error for invalid images or a PNG without a palette.
 * @param {Uint8Array | number[]} data
 * @returns {LowBitPngJs}
 */
export function decode_png_index(data) {
    const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    let ret;
    __wbg_call_guard();
    ret = wasm.decode_png_index(ptr0, len0);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return LowBitPngJs.__wrap(ret[0]);
}

/**
 * # Errors
 * Returns an error for invalid images or a PNG with a depth above four.
 * @param {Uint8Array | number[]} data
 * @returns {LowBitPngJs}
 */
export function decode_png_low(data) {
    const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    let ret;
    __wbg_call_guard();
    ret = wasm.decode_png_low(ptr0, len0);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return LowBitPngJs.__wrap(ret[0]);
}

/**
 * # Errors
 *
 * Malformed PNGs, animated PNGs, and grayscale or interlaced images below
 * 8 bits.
 * @param {Uint8Array | number[]} data
 * @returns {PngRgba8Js}
 */
export function decode_png_rgba8(data) {
    const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    let ret;
    __wbg_call_guard();
    ret = wasm.decode_png_rgba8(ptr0, len0);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return PngRgba8Js.__wrap(ret[0]);
}

/**
 * [`decode_png16_fast`] that also takes 8-bit samples, for a PNG whose
 * stored values a browser decode would colour-manage.
 * @param {Uint8Array | number[]} data
 * @returns {PngResult}
 */
export function decode_png_samples_fast(data) {
    const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    let ret;
    __wbg_call_guard();
    ret = wasm.decode_png_samples_fast(ptr0, len0);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return PngResult.__wrap(ret[0]);
}

/**
 * `band` picks one of a PAM's more than four bands.
 * @param {Uint8Array | number[]} data
 * @param {number | null} [band]
 * @returns {DecodedArray}
 */
export function decode_ppm_display_fast(data, band) {
    const val2 = +(isLikeNone(band) ? Number.MAX_SAFE_INTEGER : (band) >>> 0);
    const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    let ret;
    __wbg_call_guard();
    ret = wasm.decode_ppm_display_fast(ptr0, len0, val2);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return DecodedArray.__wrap(ret[0]);
}

/**
 * @param {Uint8Array | number[]} data
 * @returns {DecodedArray}
 */
export function decode_ppm_fast(data) {
    const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    let ret;
    __wbg_call_guard();
    ret = wasm.decode_ppm_fast(ptr0, len0);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return DecodedArray.__wrap(ret[0]);
}

/**
 * # Errors
 *
 * No such channel, an unknown compression, or damaged rows.
 * @param {Uint8Array} data
 * @param {number} index
 * @returns {PsdChannelJs}
 */
export function decode_psd_channel(data, index) {
    let ret;
    __wbg_call_guard();
    ret = wasm.decode_psd_channel(data, index);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return PsdChannelJs.__wrap(ret[0]);
}

/**
 * The whole composite of an 8- or 16-bit RGB, grayscale, duotone,
 * multichannel or Lab PSD/PSB as RGBA: the path for the colour modes
 * ag-psd refuses.
 *
 * # Errors
 *
 * Another mode or depth, an unknown compression, or a damaged row.
 * @param {Uint8Array | number[]} data
 * @returns {PsdCompositeJs}
 */
export function decode_psd_composite(data) {
    const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    let ret;
    __wbg_call_guard();
    ret = wasm.decode_psd_composite(ptr0, len0);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return PsdCompositeJs.__wrap(ret[0]);
}

/**
 * # Errors
 *
 * Counts that do not match the blob, or a row that does not fill the width.
 * @param {Uint8Array | number[]} blob
 * @param {Uint32Array | number[]} counts
 * @param {number} width
 * @param {number} rows
 * @param {Uint8Array | number[]} targets
 * @param {number} compression
 * @param {boolean} global_alpha
 * @param {boolean} grayscale
 * @param {boolean} lab
 * @param {number} depth
 * @param {boolean} skip_opaque_alpha
 * @returns {Uint8Array}
 */
export function decode_psd_composite_rows(blob, counts, width, rows, targets, compression, global_alpha, grayscale, lab, depth, skip_opaque_alpha) {
    const val4 = +width;
    const val5 = +rows;
    const val6 = +compression;
    const val7 = +global_alpha;
    const val8 = +grayscale;
    const val9 = +lab;
    const val10 = +depth;
    const val11 = +skip_opaque_alpha;
    let ptr0, len0, ptr1, len1, ptr2, len2;
    try {
        ptr0 = passArray8ToWasm0(blob, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArray32ToWasm0(counts, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
        ptr2 = passArray8ToWasm0(targets, wasm.__wbindgen_malloc);
        len2 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 1, 1); }
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 4, 4); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
        throw e;
    }
    let ret;
    __wbg_call_guard();
    ret = wasm.decode_psd_composite_rows(ptr0, len0, ptr1, len1, val4, val5, ptr2, len2, val6, val7, val8, val9, val10, val11);
    if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
    }
    var v12 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
    return v12;
}

/**
 * The RGBA samples of a layer with ZIP channels, `lengths` bytes each.
 *
 * # Errors
 *
 * A stream that is damaged or does not hold exactly the layer's samples.
 * @param {Uint8Array | number[]} blob
 * @param {Uint32Array | number[]} lengths
 * @param {number} width
 * @param {number} rows
 * @param {Uint8Array | number[]} targets
 * @param {boolean} grayscale
 * @param {number} depth
 * @param {boolean} predicted
 * @returns {Uint8Array}
 */
export function decode_psd_zip_layer(blob, lengths, width, rows, targets, grayscale, depth, predicted) {
    const val4 = +width;
    const val5 = +rows;
    const val6 = +grayscale;
    const val7 = +depth;
    const val8 = +predicted;
    let ptr0, len0, ptr1, len1, ptr2, len2;
    try {
        ptr0 = passArray8ToWasm0(blob, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArray32ToWasm0(lengths, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
        ptr2 = passArray8ToWasm0(targets, wasm.__wbindgen_malloc);
        len2 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 1, 1); }
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 4, 4); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
        throw e;
    }
    let ret;
    __wbg_call_guard();
    ret = wasm.decode_psd_zip_layer(ptr0, len0, ptr1, len1, val4, val5, ptr2, len2, val6, val7, val8);
    if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
    }
    var v9 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
    return v9;
}

/**
 * @param {Uint8Array | number[]} data
 * @param {string} options_json
 * @returns {DecodedArray}
 */
export function decode_sdt_fast(data, options_json) {
    let ptr0, len0, ptr1, len1;
    try {
        ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passStringToWasm0(options_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        len1 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
        throw e;
    }
    let ret;
    __wbg_call_guard();
    ret = wasm.decode_sdt_fast(ptr0, len0, ptr1, len1);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return DecodedArray.__wrap(ret[0]);
}

/**
 * @param {Uint8Array | number[]} data
 * @returns {DecodedArray}
 */
export function decode_sgi_fast(data) {
    const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    let ret;
    __wbg_call_guard();
    ret = wasm.decode_sgi_fast(ptr0, len0);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return DecodedArray.__wrap(ret[0]);
}

/**
 * @param {Uint8Array | number[]} data
 * @returns {RgbaRasterResult}
 */
export function decode_tga_rgba(data) {
    const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    let ret;
    __wbg_call_guard();
    ret = wasm.decode_tga_rgba(ptr0, len0);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return RgbaRasterResult.__wrap(ret[0]);
}

/**
 * @param {Uint8Array | number[]} data
 * @returns {TiffResult}
 */
export function decode_tiff(data) {
    const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    let ret;
    __wbg_call_guard();
    ret = wasm.decode_tiff(ptr0, len0);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return TiffResult.__wrap(ret[0]);
}

/**
 * @param {Uint8Array | number[]} data
 * @returns {TiffResult}
 */
export function decode_tiff_fast(data) {
    const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    let ret;
    __wbg_call_guard();
    ret = wasm.decode_tiff_fast(ptr0, len0);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return TiffResult.__wrap(ret[0]);
}

/**
 * Decode the units `[first_strip, first_strip + counts.len() / blocks_per_unit)`.
 *
 * `blob` is those units' blocks' compressed bytes concatenated in order;
 * `counts` their individual lengths, one entry per BLOCK. The geometry
 * arguments come from the plan; `tile_width`/`tile_length` are zero for a
 * stripped file, in which case a unit is one strip.
 * @param {Uint8Array | number[]} blob
 * @param {Uint32Array | number[]} counts
 * @param {number} first_strip
 * @param {number} width
 * @param {number} height
 * @param {number} channels
 * @param {number} bits_per_sample
 * @param {number} compression
 * @param {number} rows_per_strip
 * @param {number} predictor
 * @param {number} sample_format
 * @param {boolean} little_endian
 * @param {number} planar_configuration
 * @param {number} orientation
 * @param {number} tile_width
 * @param {number} tile_length
 * @param {number} blocks_across
 * @param {number} lerc_additional_compression
 * @param {number} photometric_interpretation
 * @returns {Float32Array}
 */
export function decode_tiff_float_strip_range(blob, counts, first_strip, width, height, channels, bits_per_sample, compression, rows_per_strip, predictor, sample_format, little_endian, planar_configuration, orientation, tile_width, tile_length, blocks_across, lerc_additional_compression, photometric_interpretation) {
    const val3 = +first_strip;
    const val4 = +width;
    const val5 = +height;
    const val6 = +channels;
    const val7 = +bits_per_sample;
    const val8 = +compression;
    const val9 = +rows_per_strip;
    const val10 = +predictor;
    const val11 = +sample_format;
    const val12 = +little_endian;
    const val13 = +planar_configuration;
    const val14 = +orientation;
    const val15 = +tile_width;
    const val16 = +tile_length;
    const val17 = +blocks_across;
    const val18 = +lerc_additional_compression;
    const val19 = +photometric_interpretation;
    let ptr0, len0, ptr1, len1;
    try {
        ptr0 = passArray8ToWasm0(blob, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArray32ToWasm0(counts, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 4, 4); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
        throw e;
    }
    let ret;
    __wbg_call_guard();
    ret = wasm.decode_tiff_float_strip_range(ptr0, len0, ptr1, len1, val3, val4, val5, val6, val7, val8, val9, val10, val11, val12, val13, val14, val15, val16, val17, val18, val19);
    if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
    }
    var v20 = getArrayF32FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
    return v20;
}

/**
 * `decode_tiff_float_strip_range` with the finite min/max of the returned
 * samples computed in Rust.
 *
 * # Errors
 *
 * A malformed or truncated strip range, as a JavaScript string.
 * @param {Uint8Array | number[]} blob
 * @param {Uint32Array | number[]} counts
 * @param {number} first_strip
 * @param {number} width
 * @param {number} height
 * @param {number} channels
 * @param {number} bits_per_sample
 * @param {number} compression
 * @param {number} rows_per_strip
 * @param {number} predictor
 * @param {number} sample_format
 * @param {boolean} little_endian
 * @param {number} planar_configuration
 * @param {number} orientation
 * @param {number} tile_width
 * @param {number} tile_length
 * @param {number} blocks_across
 * @param {number} lerc_additional_compression
 * @param {number} photometric_interpretation
 * @returns {F32RangeResult}
 */
export function decode_tiff_float_strip_range_stats(blob, counts, first_strip, width, height, channels, bits_per_sample, compression, rows_per_strip, predictor, sample_format, little_endian, planar_configuration, orientation, tile_width, tile_length, blocks_across, lerc_additional_compression, photometric_interpretation) {
    const val3 = +first_strip;
    const val4 = +width;
    const val5 = +height;
    const val6 = +channels;
    const val7 = +bits_per_sample;
    const val8 = +compression;
    const val9 = +rows_per_strip;
    const val10 = +predictor;
    const val11 = +sample_format;
    const val12 = +little_endian;
    const val13 = +planar_configuration;
    const val14 = +orientation;
    const val15 = +tile_width;
    const val16 = +tile_length;
    const val17 = +blocks_across;
    const val18 = +lerc_additional_compression;
    const val19 = +photometric_interpretation;
    let ptr0, len0, ptr1, len1;
    try {
        ptr0 = passArray8ToWasm0(blob, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArray32ToWasm0(counts, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 4, 4); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
        throw e;
    }
    let ret;
    __wbg_call_guard();
    ret = wasm.decode_tiff_float_strip_range_stats(ptr0, len0, ptr1, len1, val3, val4, val5, val6, val7, val8, val9, val10, val11, val12, val13, val14, val15, val16, val17, val18, val19);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return F32RangeResult.__wrap(ret[0]);
}

/**
 * @param {Uint8Array | number[]} data
 * @param {number} page_index
 * @returns {TiffResult}
 */
export function decode_tiff_page(data, page_index) {
    const val2 = +page_index;
    const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    let ret;
    __wbg_call_guard();
    ret = wasm.decode_tiff_page(ptr0, len0, val2);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return TiffResult.__wrap(ret[0]);
}

/**
 * @param {Uint8Array | number[]} data
 * @param {number} page_index
 * @returns {TiffResult}
 */
export function decode_tiff_page_fast(data, page_index) {
    const val2 = +page_index;
    const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    let ret;
    __wbg_call_guard();
    ret = wasm.decode_tiff_page_fast(ptr0, len0, val2);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return TiffResult.__wrap(ret[0]);
}

/**
 * @param {Uint8Array | number[]} data
 * @returns {TiffResult}
 */
export function decode_tiff_preview(data) {
    const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    let ret;
    __wbg_call_guard();
    ret = wasm.decode_tiff_preview(ptr0, len0);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return TiffResult.__wrap(ret[0]);
}

/**
 * The bounded preview rows of one strip range, decoded unit by unit.
 *
 * # Errors
 *
 * A malformed or truncated range, as a JavaScript string.
 * @param {Uint8Array | number[]} blob
 * @param {Uint32Array | number[]} counts
 * @param {number} first_strip
 * @param {number} width
 * @param {number} height
 * @param {number} channels
 * @param {number} bits_per_sample
 * @param {number} compression
 * @param {number} rows_per_strip
 * @param {number} predictor
 * @param {number} sample_format
 * @param {boolean} little_endian
 * @param {number} planar_configuration
 * @param {number} orientation
 * @param {number} tile_width
 * @param {number} tile_length
 * @param {number} blocks_across
 * @param {number} lerc_additional_compression
 * @param {number} photometric_interpretation
 * @param {number} reduction
 * @returns {TiffPreviewRangeResult}
 */
export function decode_tiff_preview_range(blob, counts, first_strip, width, height, channels, bits_per_sample, compression, rows_per_strip, predictor, sample_format, little_endian, planar_configuration, orientation, tile_width, tile_length, blocks_across, lerc_additional_compression, photometric_interpretation, reduction) {
    const val3 = +first_strip;
    const val4 = +width;
    const val5 = +height;
    const val6 = +channels;
    const val7 = +bits_per_sample;
    const val8 = +compression;
    const val9 = +rows_per_strip;
    const val10 = +predictor;
    const val11 = +sample_format;
    const val12 = +little_endian;
    const val13 = +planar_configuration;
    const val14 = +orientation;
    const val15 = +tile_width;
    const val16 = +tile_length;
    const val17 = +blocks_across;
    const val18 = +lerc_additional_compression;
    const val19 = +photometric_interpretation;
    const val20 = +reduction;
    let ptr0, len0, ptr1, len1;
    try {
        ptr0 = passArray8ToWasm0(blob, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArray32ToWasm0(counts, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 4, 4); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
        throw e;
    }
    let ret;
    __wbg_call_guard();
    ret = wasm.decode_tiff_preview_range(ptr0, len0, ptr1, len1, val3, val4, val5, val6, val7, val8, val9, val10, val11, val12, val13, val14, val15, val16, val17, val18, val19, val20);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return TiffPreviewRangeResult.__wrap(ret[0]);
}

/**
 * @param {Uint8Array | number[]} data
 * @param {number} page_index
 * @param {number} x
 * @param {number} y
 * @param {number} width
 * @param {number} height
 * @returns {TiffRegionJs}
 */
export function decode_tiff_region(data, page_index, x, y, width, height) {
    const val2 = +page_index;
    const val3 = +x;
    const val4 = +y;
    const val5 = +width;
    const val6 = +height;
    const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    let ret;
    __wbg_call_guard();
    ret = wasm.decode_tiff_region(ptr0, len0, val2, val3, val4, val5, val6);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return TiffRegionJs.__wrap(ret[0]);
}

/**
 * Like `decode_tiff_float_strip_range`, but returns native little-endian
 * sample bytes so the caller can wrap them in the carrier type its pipeline
 * expects with no conversion pass.
 * @param {Uint8Array | number[]} blob
 * @param {Uint32Array | number[]} counts
 * @param {number} first_strip
 * @param {number} width
 * @param {number} height
 * @param {number} channels
 * @param {number} bits_per_sample
 * @param {number} compression
 * @param {number} rows_per_strip
 * @param {number} predictor
 * @param {number} sample_format
 * @param {boolean} little_endian
 * @param {number} planar_configuration
 * @param {number} orientation
 * @param {number} tile_width
 * @param {number} tile_length
 * @param {number} blocks_across
 * @param {number} lerc_additional_compression
 * @param {number} photometric_interpretation
 * @returns {Uint8Array}
 */
export function decode_tiff_strip_range_raw(blob, counts, first_strip, width, height, channels, bits_per_sample, compression, rows_per_strip, predictor, sample_format, little_endian, planar_configuration, orientation, tile_width, tile_length, blocks_across, lerc_additional_compression, photometric_interpretation) {
    const val3 = +first_strip;
    const val4 = +width;
    const val5 = +height;
    const val6 = +channels;
    const val7 = +bits_per_sample;
    const val8 = +compression;
    const val9 = +rows_per_strip;
    const val10 = +predictor;
    const val11 = +sample_format;
    const val12 = +little_endian;
    const val13 = +planar_configuration;
    const val14 = +orientation;
    const val15 = +tile_width;
    const val16 = +tile_length;
    const val17 = +blocks_across;
    const val18 = +lerc_additional_compression;
    const val19 = +photometric_interpretation;
    let ptr0, len0, ptr1, len1;
    try {
        ptr0 = passArray8ToWasm0(blob, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArray32ToWasm0(counts, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 4, 4); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
        throw e;
    }
    let ret;
    __wbg_call_guard();
    ret = wasm.decode_tiff_strip_range_raw(ptr0, len0, ptr1, len1, val3, val4, val5, val6, val7, val8, val9, val10, val11, val12, val13, val14, val15, val16, val17, val18, val19);
    if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
    }
    var v20 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
    return v20;
}

/**
 * `decode_tiff_strip_range_raw` with the range's min/max computed in Rust and,
 * when `output_channels` > 1, the channel planes split out as well. Pass 0 or
 * 1 to skip the planes.
 *
 * # Errors
 *
 * A malformed or truncated strip range, as a JavaScript string.
 * @param {Uint8Array | number[]} blob
 * @param {Uint32Array | number[]} counts
 * @param {number} first_strip
 * @param {number} width
 * @param {number} height
 * @param {number} channels
 * @param {number} bits_per_sample
 * @param {number} compression
 * @param {number} rows_per_strip
 * @param {number} predictor
 * @param {number} sample_format
 * @param {boolean} little_endian
 * @param {number} planar_configuration
 * @param {number} orientation
 * @param {number} tile_width
 * @param {number} tile_length
 * @param {number} blocks_across
 * @param {number} lerc_additional_compression
 * @param {number} photometric_interpretation
 * @param {number} output_channels
 * @returns {RawRangeResult}
 */
export function decode_tiff_strip_range_raw_stats(blob, counts, first_strip, width, height, channels, bits_per_sample, compression, rows_per_strip, predictor, sample_format, little_endian, planar_configuration, orientation, tile_width, tile_length, blocks_across, lerc_additional_compression, photometric_interpretation, output_channels) {
    const val3 = +first_strip;
    const val4 = +width;
    const val5 = +height;
    const val6 = +channels;
    const val7 = +bits_per_sample;
    const val8 = +compression;
    const val9 = +rows_per_strip;
    const val10 = +predictor;
    const val11 = +sample_format;
    const val12 = +little_endian;
    const val13 = +planar_configuration;
    const val14 = +orientation;
    const val15 = +tile_width;
    const val16 = +tile_length;
    const val17 = +blocks_across;
    const val18 = +lerc_additional_compression;
    const val19 = +photometric_interpretation;
    const val20 = +output_channels;
    let ptr0, len0, ptr1, len1;
    try {
        ptr0 = passArray8ToWasm0(blob, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArray32ToWasm0(counts, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 4, 4); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
        throw e;
    }
    let ret;
    __wbg_call_guard();
    ret = wasm.decode_tiff_strip_range_raw_stats(ptr0, len0, ptr1, len1, val3, val4, val5, val6, val7, val8, val9, val10, val11, val12, val13, val14, val15, val16, val17, val18, val19, val20);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return RawRangeResult.__wrap(ret[0]);
}

/**
 * @param {Uint8Array | number[]} blob
 * @param {Float64Array | number[]} offsets
 * @param {Uint32Array | number[]} lengths
 * @param {number} file_size
 * @param {string} options_json
 * @returns {DecodedArray}
 */
export function decode_volume_ranged(blob, offsets, lengths, file_size, options_json) {
    const val5 = +file_size;
    let ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3;
    try {
        ptr0 = passArray8ToWasm0(blob, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArrayF64ToWasm0(offsets, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
        ptr2 = passArray32ToWasm0(lengths, wasm.__wbindgen_malloc);
        len2 = WASM_VECTOR_LEN;
        ptr3 = passStringToWasm0(options_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        len3 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr3) { wasm.__wbindgen_free(ptr3, len3 * 1, 1); }
        if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 4, 4); }
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 8, 8); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
        throw e;
    }
    let ret;
    __wbg_call_guard();
    ret = wasm.decode_volume_ranged(ptr0, len0, ptr1, len1, ptr2, len2, val5, ptr3, len3);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return DecodedArray.__wrap(ret[0]);
}

/**
 * @param {Float32Array | number[]} data
 * @param {number} width
 * @param {number} height
 * @param {string} pattern
 * @param {string} algorithm
 * @param {number} offset_x
 * @param {number} offset_y
 * @param {number} black
 * @param {number} white
 * @param {boolean} auto_wb
 * @param {number} gain_r
 * @param {number} gain_g
 * @param {number} gain_b
 * @returns {DemosaicResult}
 */
export function demosaic(data, width, height, pattern, algorithm, offset_x, offset_y, black, white, auto_wb, gain_r, gain_g, gain_b) {
    const val4 = +width;
    const val5 = +height;
    const val6 = +offset_x;
    const val7 = +offset_y;
    const val8 = +black;
    const val9 = +white;
    const val10 = +auto_wb;
    const val11 = +gain_r;
    const val12 = +gain_g;
    const val13 = +gain_b;
    let ptr0, len0, ptr1, len1, ptr2, len2;
    try {
        ptr0 = passArrayF32ToWasm0(data, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passStringToWasm0(pattern, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        len1 = WASM_VECTOR_LEN;
        ptr2 = passStringToWasm0(algorithm, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        len2 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 1, 1); }
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 4, 4); }
        throw e;
    }
    let ret;
    __wbg_call_guard();
    ret = wasm.demosaic(ptr0, len0, val4, val5, ptr1, len1, ptr2, len2, val6, val7, val8, val9, val10, val11, val12, val13);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return DemosaicResult.__wrap(ret[0]);
}

/**
 * RGBA of some rows of a camera's mosaic; see `develop_rows`.
 * @param {Uint16Array | number[]} mosaic
 * @param {number} width
 * @param {number} skip
 * @param {number} rows
 * @param {string} pattern
 * @param {string} algorithm
 * @param {number} offset_x
 * @param {number} offset_y
 * @param {number} black
 * @param {number} white
 * @param {number} gain_r
 * @param {number} gain_g
 * @param {number} gain_b
 * @param {Float32Array | number[]} matrix
 * @param {Uint8Array | number[]} table
 * @returns {Uint8Array}
 */
export function develop_mosaic_rows(mosaic, width, skip, rows, pattern, algorithm, offset_x, offset_y, black, white, gain_r, gain_g, gain_b, matrix, table) {
    const val6 = +width;
    const val7 = +skip;
    const val8 = +rows;
    const val9 = +offset_x;
    const val10 = +offset_y;
    const val11 = +black;
    const val12 = +white;
    const val13 = +gain_r;
    const val14 = +gain_g;
    const val15 = +gain_b;
    let ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4;
    try {
        ptr0 = passArray16ToWasm0(mosaic, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passStringToWasm0(pattern, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        len1 = WASM_VECTOR_LEN;
        ptr2 = passStringToWasm0(algorithm, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        len2 = WASM_VECTOR_LEN;
        ptr3 = passArrayF32ToWasm0(matrix, wasm.__wbindgen_malloc);
        len3 = WASM_VECTOR_LEN;
        ptr4 = passArray8ToWasm0(table, wasm.__wbindgen_malloc);
        len4 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr4) { wasm.__wbindgen_free(ptr4, len4 * 1, 1); }
        if (ptr3) { wasm.__wbindgen_free(ptr3, len3 * 4, 4); }
        if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 1, 1); }
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 2, 2); }
        throw e;
    }
    let ret;
    __wbg_call_guard();
    ret = wasm.develop_mosaic_rows(ptr0, len0, val6, val7, val8, ptr1, len1, ptr2, len2, val9, val10, val11, val12, val13, val14, val15, ptr3, len3, ptr4, len4);
    if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
    }
    var v16 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
    return v16;
}

/**
 * Undefined for frames that are not JPEG 2000 or are below `min_bytes`.
 * @param {Uint8Array | number[]} data
 * @param {number} frame_index
 * @param {number} min_bytes
 * @returns {DicomJpeg2000Frame | undefined}
 */
export function dicom_jpeg2000_frame(data, frame_index, min_bytes) {
    const val2 = +frame_index;
    const val3 = +min_bytes;
    const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    let ret;
    __wbg_call_guard();
    ret = wasm.dicom_jpeg2000_frame(ptr0, len0, val2, val3);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return ret[0] === 0 ? undefined : DicomJpeg2000Frame.__wrap(ret[0]);
}

/**
 * `dicom_jpeg2000_frame` on a partially read file.
 * @param {Uint8Array | number[]} blob
 * @param {Float64Array | number[]} offsets
 * @param {Uint32Array | number[]} lengths
 * @param {number} file_size
 * @param {number} frame_index
 * @param {number} min_bytes
 * @returns {DicomJpeg2000Frame | undefined}
 */
export function dicom_jpeg2000_frame_ranged(blob, offsets, lengths, file_size, frame_index, min_bytes) {
    const val4 = +file_size;
    const val5 = +frame_index;
    const val6 = +min_bytes;
    let ptr0, len0, ptr1, len1, ptr2, len2;
    try {
        ptr0 = passArray8ToWasm0(blob, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArrayF64ToWasm0(offsets, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
        ptr2 = passArray32ToWasm0(lengths, wasm.__wbindgen_malloc);
        len2 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 4, 4); }
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 8, 8); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
        throw e;
    }
    let ret;
    __wbg_call_guard();
    ret = wasm.dicom_jpeg2000_frame_ranged(ptr0, len0, ptr1, len1, ptr2, len2, val4, val5, val6);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return ret[0] === 0 ? undefined : DicomJpeg2000Frame.__wrap(ret[0]);
}

/**
 * One value of the `dicom_tags` listing in full, by row index.
 * @param {Uint8Array | number[]} data
 * @param {number} index
 * @returns {string}
 */
export function dicom_tag_value(data, index) {
    let deferred3_0;
    let deferred3_1;
    try {
        const val2 = +index;
        const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        let ret;
        __wbg_call_guard();
        ret = wasm.dicom_tag_value(ptr0, len0, val2);
        deferred3_0 = ret[0];
        deferred3_1 = ret[1];
        return getStringFromWasm0(ret[0], ret[1]);
    } finally {
        __wbg_call_guard();
        wasm.__wbindgen_free(deferred3_0, deferred3_1, 1);
    }
}

/**
 * Every data element of a DICOM file as JSON, for the Metadata panel. Runs
 * only when the panel asks; see `formats/dicom_tags.rs` for the shape.
 * @param {Uint8Array | number[]} data
 * @returns {string}
 */
export function dicom_tags(data) {
    let deferred2_0;
    let deferred2_1;
    try {
        const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        let ret;
        __wbg_call_guard();
        ret = wasm.dicom_tags(ptr0, len0);
        deferred2_0 = ret[0];
        deferred2_1 = ret[1];
        return getStringFromWasm0(ret[0], ret[1]);
    } finally {
        __wbg_call_guard();
        wasm.__wbindgen_free(deferred2_0, deferred2_1, 1);
    }
}

/**
 * SQUARED Euclidean distance from each set pixel to the nearest background
 * pixel — the same convention the TypeScript used, so callers that compare
 * against a squared radius keep working unchanged.
 * @param {Uint8Array | number[]} mask
 * @param {number} width
 * @param {number} height
 * @returns {Float64Array}
 */
export function distance_transform_fast(mask, width, height) {
    const val2 = +width;
    const val3 = +height;
    const ptr0 = passArray8ToWasm0(mask, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    let ret;
    __wbg_call_guard();
    ret = wasm.distance_transform_fast(ptr0, len0, val2, val3);
    if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
    }
    var v4 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v4;
}

/**
 * # Errors
 *
 * Incomplete pixels or oversized output.
 * @param {Uint8Array | number[]} bytes
 * @returns {Float32Array}
 */
export function expand_hdr_rgbe(bytes) {
    const ptr0 = passArray8ToWasm0(bytes, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    let ret;
    __wbg_call_guard();
    ret = wasm.expand_hdr_rgbe(ptr0, len0);
    if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
    }
    var v2 = getArrayF32FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
    return v2;
}

/**
 * @param {Uint8Array} data
 * @returns {ExrZipPlanJs | undefined}
 */
export function exr_zip_f32_plan(data) {
    let ret;
    __wbg_call_guard();
    ret = wasm.exr_zip_f32_plan(data);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return ret[0] === 0 ? undefined : ExrZipPlanJs.__wrap(ret[0]);
}

/**
 * `exr_zip_f32_plan` for channel group `group` (as `decode_exr_channels`
 * numbers them).
 * @param {Uint8Array} data
 * @param {number} group
 * @param {string} label
 * @returns {ExrZipPlanJs | undefined}
 */
export function exr_zip_f32_plan_channels(data, group, label) {
    const val2 = +group;
    const ptr0 = passStringToWasm0(label, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    let ret;
    __wbg_call_guard();
    ret = wasm.exr_zip_f32_plan_channels(data, val2, ptr0, len0);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return ret[0] === 0 ? undefined : ExrZipPlanJs.__wrap(ret[0]);
}

/**
 * @param {Uint8Array | number[]} data
 * @returns {string}
 */
export function extract_exif_tags(data) {
    let deferred2_0;
    let deferred2_1;
    try {
        const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        let ret;
        __wbg_call_guard();
        ret = wasm.extract_exif_tags(ptr0, len0);
        deferred2_0 = ret[0];
        deferred2_1 = ret[1];
        return getStringFromWasm0(ret[0], ret[1]);
    } finally {
        __wbg_call_guard();
        wasm.__wbindgen_free(deferred2_0, deferred2_1, 1);
    }
}

/**
 * Fills enclosed holes in a binary mask. Returns a mask of the same size.
 * @param {Uint8Array | number[]} mask
 * @param {number} width
 * @param {number} height
 * @param {number | null} [object_connectivity]
 * @returns {Uint8Array}
 */
export function fill_mask_holes_fast(mask, width, height, object_connectivity) {
    const val2 = +width;
    const val3 = +height;
    const val4 = +(isLikeNone(object_connectivity) ? 0xFFFFFF : object_connectivity);
    const ptr0 = passArray8ToWasm0(mask, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    let ret;
    __wbg_call_guard();
    ret = wasm.fill_mask_holes_fast(ptr0, len0, val2, val3, val4);
    if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
    }
    var v5 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
    return v5;
}

/**
 * Separable Gaussian blur. Non-finite samples are skipped and the weights
 * renormalised, so a NaN neighbour is ignored rather than darkening the result.
 * @param {Float32Array | number[]} plane
 * @param {number} width
 * @param {number} height
 * @param {number} sigma
 * @returns {Float32Array}
 */
export function gaussian_blur_fast(plane, width, height, sigma) {
    const val2 = +width;
    const val3 = +height;
    const val4 = +sigma;
    const ptr0 = passArrayF32ToWasm0(plane, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    let ret;
    __wbg_call_guard();
    ret = wasm.gaussian_blur_fast(ptr0, len0, val2, val3, val4);
    if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
    }
    var v5 = getArrayF32FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
    return v5;
}

/**
 * Binary mask from a global value window.
 * @param {Float32Array | number[]} plane
 * @param {number} low
 * @param {number} high
 * @returns {Uint8Array}
 */
export function global_threshold_mask_fast(plane, low, high) {
    const val2 = +low;
    const val3 = +high;
    const ptr0 = passArrayF32ToWasm0(plane, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    let ret;
    __wbg_call_guard();
    ret = wasm.global_threshold_mask_fast(ptr0, len0, val2, val3);
    var v4 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
    return v4;
}

/**
 * The file inside a gzip stream of one or more members.
 * @param {Uint8Array | number[]} data
 * @returns {Uint8Array}
 */
export function gunzip(data) {
    const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    let ret;
    __wbg_call_guard();
    ret = wasm.gunzip(ptr0, len0);
    if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
    }
    var v2 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
    return v2;
}

/**
 * @returns {Float32Array}
 */
export function hdr_exponent_scales() {
    let ret;
    __wbg_call_guard();
    ret = wasm.hdr_exponent_scales();
    var v1 = getArrayF32FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
    return v1;
}

/**
 * The luminance of one PQ or HLG pixel in nits.
 *
 * # Errors
 *
 * Unsupported transfers, depths, channel counts or primaries.
 * @param {Uint16Array | number[]} pixel
 * @param {number} transfer
 * @param {Float32Array | number[]} primaries
 * @param {number} bits
 * @param {boolean} full_range
 * @returns {number}
 */
export function hdr_pixel_nits(pixel, transfer, primaries, bits, full_range) {
    const val3 = +transfer;
    const val4 = +bits;
    const val5 = +full_range;
    let ptr0, len0, ptr1, len1;
    try {
        ptr0 = passArray16ToWasm0(pixel, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArrayF32ToWasm0(primaries, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 4, 4); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 2, 2); }
        throw e;
    }
    let ret;
    __wbg_call_guard();
    ret = wasm.hdr_pixel_nits(ptr0, len0, val3, ptr1, len1, val4, val5);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return ret[0];
}

/**
 * # Errors
 *
 * The same header and RLE errors as `decode_hdr_fast`.
 * @param {Uint8Array | number[]} data
 * @returns {HdrScanlinePlanJs}
 */
export function hdr_scanline_plan(data) {
    const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    let ret;
    __wbg_call_guard();
    ret = wasm.hdr_scanline_plan(ptr0, len0);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return HdrScanlinePlanJs.__wrap(ret[0]);
}

/**
 * PQ (CICP transfer 16) or HLG (18) samples for the default display settings,
 * 1 being white paper.
 *
 * # Errors
 *
 * Unsupported transfers, depths, channel counts or primaries.
 * @param {Uint16Array | number[]} samples
 * @param {number} channels
 * @param {number} transfer
 * @param {Float32Array | number[]} primaries
 * @param {number} bits
 * @param {boolean} full_range
 * @returns {Float32Array}
 */
export function hdr_to_display(samples, channels, transfer, primaries, bits, full_range) {
    const val3 = +channels;
    const val4 = +transfer;
    const val5 = +bits;
    const val6 = +full_range;
    let ptr0, len0, ptr1, len1;
    try {
        ptr0 = passArray16ToWasm0(samples, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArrayF32ToWasm0(primaries, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 4, 4); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 2, 2); }
        throw e;
    }
    let ret;
    __wbg_call_guard();
    ret = wasm.hdr_to_display(ptr0, len0, val3, val4, ptr1, len1, val5, val6);
    if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
    }
    var v7 = getArrayF32FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
    return v7;
}

/**
 * @param {Uint8Array | number[]} data
 * @returns {string}
 */
export function heic_plan(data) {
    let deferred3_0;
    let deferred3_1;
    try {
        const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        let ret;
        __wbg_call_guard();
        ret = wasm.heic_plan(ptr0, len0);
        var ptr2 = ret[0];
        var len2 = ret[1];
        if (ret[3]) {
            ptr2 = 0; len2 = 0;
            throw takeFromExternrefTable0(ret[2]);
        }
        deferred3_0 = ptr2;
        deferred3_1 = len2;
        return getStringFromWasm0(ptr2, len2);
    } finally {
        __wbg_call_guard();
        wasm.__wbindgen_free(deferred3_0, deferred3_1, 1);
    }
}

/**
 * @param {Uint8Array | number[]} data
 * @param {string} format
 * @returns {string}
 */
export function image_details(data, format) {
    let deferred4_0;
    let deferred4_1;
    try {
        let ptr0, len0, ptr1, len1;
        try {
            ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
            len0 = WASM_VECTOR_LEN;
            ptr1 = passStringToWasm0(format, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            len1 = WASM_VECTOR_LEN;
        } catch (e) {
            if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
            if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
            throw e;
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.image_details(ptr0, len0, ptr1, len1);
        var ptr3 = ret[0];
        var len3 = ret[1];
        if (ret[3]) {
            ptr3 = 0; len3 = 0;
            throw takeFromExternrefTable0(ret[2]);
        }
        deferred4_0 = ptr3;
        deferred4_1 = len3;
        return getStringFromWasm0(ptr3, len3);
    } finally {
        __wbg_call_guard();
        wasm.__wbindgen_free(deferred4_0, deferred4_1, 1);
    }
}

/**
 * One share of a JPEG 2000 file's code blocks, entropy-decoded, for a strip
 * worker; see `core::jpeg2000_code_block_part`. In both builds so the core
 * glue the workers load exports it; only the codec module implements it.
 * @param {Uint8Array | number[]} data
 * @param {number} part
 * @param {number} parts
 * @param {number | null} [view]
 * @param {number | null} [reduction]
 * @returns {Float32Array}
 */
export function jpeg2000_code_block_part(data, part, parts, view, reduction) {
    const val2 = +part;
    const val3 = +parts;
    const val4 = +(isLikeNone(view) ? Number.MAX_SAFE_INTEGER : (view) >>> 0);
    const val5 = +(isLikeNone(reduction) ? 0xFFFFFF : reduction);
    const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    let ret;
    __wbg_call_guard();
    ret = wasm.jpeg2000_code_block_part(ptr0, len0, val2, val3, val4, val5);
    if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
    }
    var v6 = getArrayF32FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
    return v6;
}

/**
 * @param {Uint8Array | number[]} data
 * @returns {string}
 */
export function jpeg_damage_note(data) {
    let deferred2_0;
    let deferred2_1;
    try {
        const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        let ret;
        __wbg_call_guard();
        ret = wasm.jpeg_damage_note(ptr0, len0);
        deferred2_0 = ret[0];
        deferred2_1 = ret[1];
        return getStringFromWasm0(ret[0], ret[1]);
    } finally {
        __wbg_call_guard();
        wasm.__wbindgen_free(deferred2_0, deferred2_1, 1);
    }
}

/**
 * Labels connected runs of non-zero mask entries. `connectivity` is 4 or 8.
 * @param {Uint8Array | number[]} mask
 * @param {number} width
 * @param {number} height
 * @param {number} connectivity
 * @returns {LabelResult}
 */
export function label_components_fast(mask, width, height, connectivity) {
    const val2 = +width;
    const val3 = +height;
    const val4 = +connectivity;
    const ptr0 = passArray8ToWasm0(mask, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    let ret;
    __wbg_call_guard();
    ret = wasm.label_components_fast(ptr0, len0, val2, val3, val4);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return LabelResult.__wrap(ret[0]);
}

/**
 * Linear RGB or RGBA samples in other primaries (x and y of red, green, blue
 * and white) as linear sRGB.
 *
 * # Errors
 *
 * Samples that are not RGB or RGBA, or primaries that span no colour space.
 * @param {Float32Array | number[]} samples
 * @param {number} channels
 * @param {Float32Array | number[]} primaries
 * @returns {Float32Array}
 */
export function linear_rgb_to_srgb(samples, channels, primaries) {
    const val3 = +channels;
    let ptr0, len0, ptr1, len1;
    try {
        ptr0 = passArrayF32ToWasm0(samples, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArrayF32ToWasm0(primaries, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 4, 4); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 4, 4); }
        throw e;
    }
    let ret;
    __wbg_call_guard();
    ret = wasm.linear_rgb_to_srgb(ptr0, len0, val3, ptr1, len1);
    if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
    }
    var v4 = getArrayF32FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
    return v4;
}

/**
 * Any global auto-threshold method applied per neighbourhood, bilinearly
 * interpolated between tiles. `min_contrast` uses NaN to mean "use the
 * method's default (0.25)".
 * @param {Float32Array | number[]} plane
 * @param {number} width
 * @param {number} height
 * @param {string} method
 * @param {number} radius
 * @param {boolean} dark_background
 * @param {number} min_contrast
 * @returns {Uint8Array}
 */
export function local_auto_threshold_mask_fast(plane, width, height, method, radius, dark_background, min_contrast) {
    const val3 = +width;
    const val4 = +height;
    const val5 = +radius;
    const val6 = +dark_background;
    const val7 = +min_contrast;
    let ptr0, len0, ptr1, len1;
    try {
        ptr0 = passArrayF32ToWasm0(plane, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passStringToWasm0(method, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        len1 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 4, 4); }
        throw e;
    }
    let ret;
    __wbg_call_guard();
    ret = wasm.local_auto_threshold_mask_fast(ptr0, len0, val3, val4, ptr1, len1, val5, val6, val7);
    if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
    }
    var v8 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
    return v8;
}

/**
 * Per-pixel local threshold surface (Sauvola/Niblack/Phansalkar/mean/median).
 * `r` and `offset` use NaN to mean "use the method's default", matching the
 * TypeScript's optional `r?`/`offset?` fields.
 * @param {Float32Array | number[]} plane
 * @param {number} width
 * @param {number} height
 * @param {string} method
 * @param {number} radius
 * @param {number} k
 * @param {number} r
 * @param {number} offset
 * @param {boolean} dark_background
 * @returns {Uint8Array}
 */
export function local_threshold_mask_fast(plane, width, height, method, radius, k, r, offset, dark_background) {
    const val3 = +width;
    const val4 = +height;
    const val5 = +radius;
    const val6 = +k;
    const val7 = +r;
    const val8 = +offset;
    const val9 = +dark_background;
    let ptr0, len0, ptr1, len1;
    try {
        ptr0 = passArrayF32ToWasm0(plane, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passStringToWasm0(method, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        len1 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 4, 4); }
        throw e;
    }
    let ret;
    __wbg_call_guard();
    ret = wasm.local_threshold_mask_fast(ptr0, len0, val3, val4, ptr1, len1, val5, val6, val7, val8, val9);
    if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
    }
    var v10 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
    return v10;
}

/**
 * @param {Float32Array} best
 * @param {Float32Array | number[]} plane
 * @param {boolean} maximum
 */
export function projection_extrema_f32(best, plane, maximum) {
    const val3 = +maximum;
    let ptr0, len0, ptr1, len1;
    try {
        ptr0 = passArrayF32ToWasm0(best, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArrayF32ToWasm0(plane, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 4, 4); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 4, 4); }
        throw e;
    }
    __wbg_call_guard();
    wasm.projection_extrema_f32(ptr0, len0, best, ptr1, len1, val3);
}

/**
 * @param {Float64Array} best
 * @param {Float64Array | number[]} plane
 * @param {boolean} maximum
 */
export function projection_extrema_f64(best, plane, maximum) {
    const val3 = +maximum;
    let ptr0, len0, ptr1, len1;
    try {
        ptr0 = passArrayF64ToWasm0(best, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArrayF64ToWasm0(plane, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 8, 8); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 8, 8); }
        throw e;
    }
    __wbg_call_guard();
    wasm.projection_extrema_f64(ptr0, len0, best, ptr1, len1, val3);
}

/**
 * Finish a span of a double-precision projection. Return its count of
 * finite values, with the top bit set if the float32 display buffer
 * cannot preserve every finite value. The caller sends at most 65536.
 * @param {Float64Array} values
 * @param {Uint32Array | number[]} missing
 * @param {number} planes
 * @param {boolean} mean
 * @returns {number}
 */
export function projection_finish_f64(values, missing, planes, mean) {
    const val3 = +planes;
    const val4 = +mean;
    let ptr0, len0, ptr1, len1;
    try {
        ptr0 = passArrayF64ToWasm0(values, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArray32ToWasm0(missing, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 4, 4); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 8, 8); }
        throw e;
    }
    let ret;
    __wbg_call_guard();
    ret = wasm.projection_finish_f64(ptr0, len0, values, ptr1, len1, val3, val4);
    return ret >>> 0;
}

/**
 * Ignore NaNs for both the sum and the mean. An empty missing-count
 * slice avoids an allocation for dense images. Return true when the
 * caller needs to start counting gaps from this span.
 * @param {Float64Array} values
 * @param {Float32Array | number[]} plane
 * @param {Uint32Array} missing
 * @returns {boolean}
 */
export function projection_sum_f32(values, plane, missing) {
    let ptr0, len0, ptr1, len1, ptr2, len2;
    try {
        ptr0 = passArrayF64ToWasm0(values, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArrayF32ToWasm0(plane, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
        ptr2 = passArray32ToWasm0(missing, wasm.__wbindgen_malloc);
        len2 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 4, 4); }
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 4, 4); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 8, 8); }
        throw e;
    }
    let ret;
    __wbg_call_guard();
    ret = wasm.projection_sum_f32(ptr0, len0, values, ptr1, len1, ptr2, len2, missing);
    return ret !== 0;
}

/**
 * Ignore NaNs for both the sum and the mean. An empty missing-count
 * slice avoids an allocation for dense images. Return true when the
 * caller needs to start counting gaps from this span.
 * @param {Float64Array} values
 * @param {Float64Array | number[]} plane
 * @param {Uint32Array} missing
 * @returns {boolean}
 */
export function projection_sum_f64(values, plane, missing) {
    let ptr0, len0, ptr1, len1, ptr2, len2;
    try {
        ptr0 = passArrayF64ToWasm0(values, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArrayF64ToWasm0(plane, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
        ptr2 = passArray32ToWasm0(missing, wasm.__wbindgen_malloc);
        len2 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 4, 4); }
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 8, 8); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 8, 8); }
        throw e;
    }
    let ret;
    __wbg_call_guard();
    ret = wasm.projection_sum_f64(ptr0, len0, values, ptr1, len1, ptr2, len2, missing);
    return ret !== 0;
}

/**
 * # Errors
 *
 * Not a PSD/PSB, a bitmap document, or truncated.
 * @param {Uint8Array} data
 * @returns {PsdChannelListJs}
 */
export function psd_channels(data) {
    let ret;
    __wbg_call_guard();
    ret = wasm.psd_channels(data);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return PsdChannelListJs.__wrap(ret[0]);
}

/**
 * # Errors
 *
 * Not an RGB or grayscale PSD/PSB with a raw or `PackBits` composite, or
 * truncated.
 * @param {Uint8Array} data
 * @returns {PsdCompositePlanJs}
 */
export function psd_composite_plan(data) {
    let ret;
    __wbg_call_guard();
    ret = wasm.psd_composite_plan(data);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return PsdCompositePlanJs.__wrap(ret[0]);
}

/**
 * See `core::read_contents_ranged`.
 * @param {Uint8Array | number[]} blob
 * @param {Float64Array | number[]} offsets
 * @param {Uint32Array | number[]} lengths
 * @param {number} file_size
 * @param {string} request_json
 * @returns {ContentsAnswer}
 */
export function read_contents_ranged(blob, offsets, lengths, file_size, request_json) {
    const val5 = +file_size;
    let ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3;
    try {
        ptr0 = passArray8ToWasm0(blob, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArrayF64ToWasm0(offsets, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
        ptr2 = passArray32ToWasm0(lengths, wasm.__wbindgen_malloc);
        len2 = WASM_VECTOR_LEN;
        ptr3 = passStringToWasm0(request_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        len3 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr3) { wasm.__wbindgen_free(ptr3, len3 * 1, 1); }
        if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 4, 4); }
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 8, 8); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
        throw e;
    }
    let ret;
    __wbg_call_guard();
    ret = wasm.read_contents_ranged(ptr0, len0, ptr1, len1, ptr2, len2, val5, ptr3, len3);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return ContentsAnswer.__wrap(ret[0]);
}

/**
 * @param {Uint8Array | number[]} header
 * @returns {string}
 */
export function remote_tiff_header(header) {
    let deferred3_0;
    let deferred3_1;
    try {
        const ptr0 = passArray8ToWasm0(header, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        let ret;
        __wbg_call_guard();
        ret = wasm.remote_tiff_header(ptr0, len0);
        var ptr2 = ret[0];
        var len2 = ret[1];
        if (ret[3]) {
            ptr2 = 0; len2 = 0;
            throw takeFromExternrefTable0(ret[2]);
        }
        deferred3_0 = ptr2;
        deferred3_1 = len2;
        return getStringFromWasm0(ptr2, len2);
    } finally {
        __wbg_call_guard();
        wasm.__wbindgen_free(deferred3_0, deferred3_1, 1);
    }
}

/**
 * @param {Uint8Array | number[]} header
 * @param {Uint8Array | number[]} data
 * @param {number} offset
 * @returns {string}
 */
export function remote_tiff_ifd(header, data, offset) {
    let deferred5_0;
    let deferred5_1;
    try {
        const val3 = +offset;
        let ptr0, len0, ptr1, len1;
        try {
            ptr0 = passArray8ToWasm0(header, wasm.__wbindgen_malloc);
            len0 = WASM_VECTOR_LEN;
            ptr1 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
            len1 = WASM_VECTOR_LEN;
        } catch (e) {
            if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
            if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
            throw e;
        }
        let ret;
        __wbg_call_guard();
        ret = wasm.remote_tiff_ifd(ptr0, len0, ptr1, len1, val3);
        var ptr4 = ret[0];
        var len4 = ret[1];
        if (ret[3]) {
            ptr4 = 0; len4 = 0;
            throw takeFromExternrefTable0(ret[2]);
        }
        deferred5_0 = ptr4;
        deferred5_1 = len4;
        return getStringFromWasm0(ptr4, len4);
    } finally {
        __wbg_call_guard();
        wasm.__wbindgen_free(deferred5_0, deferred5_1, 1);
    }
}

/**
 * @param {Uint8Array | number[]} data
 * @param {number} item_bytes
 * @param {boolean} little
 * @returns {Float64Array}
 */
export function remote_tiff_index_values(data, item_bytes, little) {
    const val2 = +item_bytes;
    const val3 = +little;
    const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    let ret;
    __wbg_call_guard();
    ret = wasm.remote_tiff_index_values(ptr0, len0, val2, val3);
    if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
    }
    var v4 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v4;
}

/**
 * A TIFF without pixels describing one page, after the page it reduces when
 * `parent_ifd` is not empty.
 * @param {Uint8Array | number[]} header
 * @param {Uint8Array | number[]} parent_ifd
 * @param {Uint8Array | number[]} parent_values
 * @param {Uint8Array | number[]} ifd
 * @param {Uint8Array | number[]} values
 * @returns {Uint8Array}
 */
export function remote_tiff_metadata_file(header, parent_ifd, parent_values, ifd, values) {
    let ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4;
    try {
        ptr0 = passArray8ToWasm0(header, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArray8ToWasm0(parent_ifd, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
        ptr2 = passArray8ToWasm0(parent_values, wasm.__wbindgen_malloc);
        len2 = WASM_VECTOR_LEN;
        ptr3 = passArray8ToWasm0(ifd, wasm.__wbindgen_malloc);
        len3 = WASM_VECTOR_LEN;
        ptr4 = passArray8ToWasm0(values, wasm.__wbindgen_malloc);
        len4 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr4) { wasm.__wbindgen_free(ptr4, len4 * 1, 1); }
        if (ptr3) { wasm.__wbindgen_free(ptr3, len3 * 1, 1); }
        if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 1, 1); }
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
        throw e;
    }
    let ret;
    __wbg_call_guard();
    ret = wasm.remote_tiff_metadata_file(ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4);
    if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
    }
    var v6 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
    return v6;
}

/**
 * The page directory of a TIFF read by range, from each directory's `facts`.
 * @param {Float64Array | number[]} facts
 * @returns {string}
 */
export function remote_tiff_page_directory(facts) {
    let deferred2_0;
    let deferred2_1;
    try {
        const ptr0 = passArrayF64ToWasm0(facts, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        let ret;
        __wbg_call_guard();
        ret = wasm.remote_tiff_page_directory(ptr0, len0);
        deferred2_0 = ret[0];
        deferred2_1 = ret[1];
        return getStringFromWasm0(ret[0], ret[1]);
    } finally {
        __wbg_call_guard();
        wasm.__wbindgen_free(deferred2_0, deferred2_1, 1);
    }
}

/**
 * The start of a TIFF holding one page, or a window of its blocks. `window`
 * is column, row, columns and rows, in blocks; the caller appends the blocks.
 * @param {Uint8Array | number[]} header
 * @param {Uint8Array | number[]} ifd
 * @param {Uint8Array | number[]} values
 * @param {Uint32Array | number[]} window
 * @param {Float64Array | number[]} counts
 * @returns {Uint8Array}
 */
export function remote_tiff_page_head(header, ifd, values, window, counts) {
    let ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4;
    try {
        ptr0 = passArray8ToWasm0(header, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArray8ToWasm0(ifd, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
        ptr2 = passArray8ToWasm0(values, wasm.__wbindgen_malloc);
        len2 = WASM_VECTOR_LEN;
        ptr3 = passArray32ToWasm0(window, wasm.__wbindgen_malloc);
        len3 = WASM_VECTOR_LEN;
        ptr4 = passArrayF64ToWasm0(counts, wasm.__wbindgen_malloc);
        len4 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr4) { wasm.__wbindgen_free(ptr4, len4 * 8, 8); }
        if (ptr3) { wasm.__wbindgen_free(ptr3, len3 * 4, 4); }
        if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 1, 1); }
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
        throw e;
    }
    let ret;
    __wbg_call_guard();
    ret = wasm.remote_tiff_page_head(ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4);
    if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
    }
    var v6 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
    return v6;
}

/**
 * Planes that follow a single directory: how many it says there are, and the
 * bytes of a strip and of a plane. Empty for an ordinary page.
 * @param {Uint8Array | number[]} header
 * @param {Uint8Array | number[]} ifd
 * @param {Uint8Array | number[]} values
 * @returns {Float64Array}
 */
export function remote_tiff_stack_planes(header, ifd, values) {
    let ptr0, len0, ptr1, len1, ptr2, len2;
    try {
        ptr0 = passArray8ToWasm0(header, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArray8ToWasm0(ifd, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
        ptr2 = passArray8ToWasm0(values, wasm.__wbindgen_malloc);
        len2 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 1, 1); }
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
        throw e;
    }
    let ret;
    __wbg_call_guard();
    ret = wasm.remote_tiff_stack_planes(ptr0, len0, ptr1, len1, ptr2, len2);
    if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
    }
    var v4 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v4;
}

/**
 * How many planes of that stack the file holds, or 0 when they are not there.
 * @param {Float64Array | number[]} stack
 * @param {Float64Array | number[]} offsets
 * @param {Float64Array | number[]} counts
 * @param {number} file_size
 * @returns {number}
 */
export function remote_tiff_stack_planes_held(stack, offsets, counts, file_size) {
    const val4 = +file_size;
    let ptr0, len0, ptr1, len1, ptr2, len2;
    try {
        ptr0 = passArrayF64ToWasm0(stack, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArrayF64ToWasm0(offsets, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
        ptr2 = passArrayF64ToWasm0(counts, wasm.__wbindgen_malloc);
        len2 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 8, 8); }
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 8, 8); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 8, 8); }
        throw e;
    }
    let ret;
    __wbg_call_guard();
    ret = wasm.remote_tiff_stack_planes_held(ptr0, len0, ptr1, len1, ptr2, len2, val4);
    return ret;
}

/**
 * Replace the instance by a fresh one: a crash can leave it in a bad state, and
 * memory it once grew to is never given back. Objects that are still alive are
 * lost. This makes wasm-bindgen emit what that takes; the build then has the
 * bindings do it at once (`finishBindings` in `scripts/strip-wasm-names.mjs`).
 */
export function reset_instance() {
    __wbg_reset_state();
}

/**
 * Range-only scans for bounded chunks of a native scalar raster. Each chunk
 * uses a bounded copy in linear memory and needs no dataset object.
 * Counts are exact for the entire wasm32 address space.
 * @param {Float32Array | number[]} data
 * @returns {Float64Array}
 */
export function scalar_range_f32(data) {
    const ptr0 = passArrayF32ToWasm0(data, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    let ret;
    __wbg_call_guard();
    ret = wasm.scalar_range_f32(ptr0, len0);
    var v2 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v2;
}

/**
 * @param {Uint16Array | number[]} data
 * @returns {Float64Array}
 */
export function scalar_range_u16(data) {
    const ptr0 = passArray16ToWasm0(data, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    let ret;
    __wbg_call_guard();
    ret = wasm.scalar_range_u16(ptr0, len0);
    var v2 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v2;
}

/**
 * @param {Uint8Array | number[]} data
 * @returns {Float64Array}
 */
export function scalar_range_u8(data) {
    const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    let ret;
    __wbg_call_guard();
    ret = wasm.scalar_range_u8(ptr0, len0);
    var v2 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v2;
}

/**
 * Installed when the module starts: a first panic without the hook would leave
 * the thread panicking, and installing it afterwards aborts every later call.
 */
export function start() {
    __wbg_call_guard();
    wasm.start();
}

/**
 * Background subtraction by morphological opening.
 * @param {Float32Array | number[]} plane
 * @param {number} width
 * @param {number} height
 * @param {number} radius
 * @param {boolean} light_background
 * @returns {Float32Array}
 */
export function subtract_background_fast(plane, width, height, radius, light_background) {
    const val2 = +width;
    const val3 = +height;
    const val4 = +radius;
    const val5 = +light_background;
    const ptr0 = passArrayF32ToWasm0(plane, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    let ret;
    __wbg_call_guard();
    ret = wasm.subtract_background_fast(ptr0, len0, val2, val3, val4, val5);
    if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
    }
    var v6 = getArrayF32FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
    return v6;
}

/**
 * Swap byte order in a bounded chunk of TIFF or NetPBM samples.
 * @param {Uint8Array} data
 * @param {number} width
 */
export function swap_sample_bytes(data, width) {
    const val2 = +width;
    var ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
    var len0 = WASM_VECTOR_LEN;
    __wbg_call_guard();
    wasm.swap_sample_bytes(ptr0, len0, data, val2);
}

/**
 * @param {Uint8Array | number[]} data
 * @returns {TiffFloatStripPlanJs | undefined}
 */
export function tiff_float_strip_plan(data) {
    const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    let ret;
    __wbg_call_guard();
    ret = wasm.tiff_float_strip_plan(ptr0, len0);
    return ret === 0 ? undefined : TiffFloatStripPlanJs.__wrap(ret);
}

/**
 * `tiff_float_strip_plan` for any zero-based page of a multi-image file.
 * @param {Uint8Array | number[]} data
 * @param {number} page_index
 * @returns {TiffFloatStripPlanJs | undefined}
 */
export function tiff_float_strip_plan_page(data, page_index) {
    const val2 = +page_index;
    const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    let ret;
    __wbg_call_guard();
    ret = wasm.tiff_float_strip_plan_page(ptr0, len0, val2);
    return ret === 0 ? undefined : TiffFloatStripPlanJs.__wrap(ret);
}

/**
 * @param {Uint8Array | number[]} data
 * @returns {number}
 */
export function tiff_page_count(data) {
    const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    let ret;
    __wbg_call_guard();
    ret = wasm.tiff_page_count(ptr0, len0);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return ret[0] >>> 0;
}

/**
 * Classify every image in a TIFF's IFD chain without decoding pixels. Used
 * when a page directory is wanted for a file that was not decoded through
 * this module (or before deciding which page to decode).
 * @param {Uint8Array | number[]} data
 * @returns {string}
 */
export function tiff_page_directory(data) {
    let deferred2_0;
    let deferred2_1;
    try {
        const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        let ret;
        __wbg_call_guard();
        ret = wasm.tiff_page_directory(ptr0, len0);
        deferred2_0 = ret[0];
        deferred2_1 = ret[1];
        return getStringFromWasm0(ret[0], ret[1]);
    } finally {
        __wbg_call_guard();
        wasm.__wbindgen_free(deferred2_0, deferred2_1, 1);
    }
}

/**
 * `decode_tiff_preview` without pixels or range, for the strip pool.
 *
 * # Errors
 *
 * A TIFF with no bounded preview route.
 * @param {Uint8Array | number[]} data
 * @returns {TiffResult}
 */
export function tiff_preview_header(data) {
    const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    let ret;
    __wbg_call_guard();
    ret = wasm.tiff_preview_header(ptr0, len0);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return TiffResult.__wrap(ret[0]);
}

/**
 * @param {Uint8Array | number[]} data
 * @returns {number}
 */
export function tiff_preview_reduction(data) {
    const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    let ret;
    __wbg_call_guard();
    ret = wasm.tiff_preview_reduction(ptr0, len0);
    return ret >>> 0;
}

/**
 * Whether a page can be served a region at a time, without decoding anything.
 * @param {Uint8Array | number[]} data
 * @param {number} page_index
 * @returns {boolean}
 */
export function tiff_region_decode_available(data, page_index) {
    const val2 = +page_index;
    const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    let ret;
    __wbg_call_guard();
    ret = wasm.tiff_region_decode_available(ptr0, len0, val2);
    return ret !== 0;
}

/**
 * The same RGB range for native TIFF views as for decoded blocks.
 * @param {Uint8Array | number[]} data
 * @param {number} bits
 * @returns {Float64Array}
 */
export function tiff_rgba_range(data, bits) {
    const val2 = +bits;
    const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    let ret;
    __wbg_call_guard();
    ret = wasm.tiff_rgba_range(ptr0, len0, val2);
    var v3 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v3;
}

/**
 * Tags and page count for a strip-parallel decode. Parses the IFD only — the
 * pixels come from `decode_tiff_float_strip_range` on the worker pool.
 * @param {Uint8Array | number[]} data
 * @returns {TiffStripMetadataJs}
 */
export function tiff_strip_metadata(data) {
    const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    let ret;
    __wbg_call_guard();
    ret = wasm.tiff_strip_metadata(ptr0, len0);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return TiffStripMetadataJs.__wrap(ret[0]);
}

/**
 * `tiff_strip_metadata` with the tags of any zero-based page.
 * @param {Uint8Array | number[]} data
 * @param {number} page_index
 * @returns {TiffStripMetadataJs}
 */
export function tiff_strip_metadata_page(data, page_index) {
    const val2 = +page_index;
    const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    let ret;
    __wbg_call_guard();
    ret = wasm.tiff_strip_metadata_page(ptr0, len0, val2);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return TiffStripMetadataJs.__wrap(ret[0]);
}

/**
 * Rows `first..end` of a 10 or 12-bit picture given as Y'CbCr planes, as RGB
 * of the same depth. `y` starts at row `first`, `u` and `v` at `chroma_first`.
 *
 * # Errors
 *
 * An unsupported matrix, or planes without the rows this needs.
 * @param {Uint16Array | number[]} y
 * @param {Uint16Array | number[]} u
 * @param {Uint16Array | number[]} v
 * @param {Uint32Array | number[]} strides
 * @param {number} first
 * @param {number} end
 * @param {number} chroma_first
 * @param {number} width
 * @param {number} height
 * @param {boolean} halved_columns
 * @param {boolean} halved_rows
 * @param {number} bits
 * @param {number} matrix
 * @param {boolean} full_range
 * @returns {Uint16Array}
 */
export function yuv_rows_to_rgb16(y, u, v, strides, first, end, chroma_first, width, height, halved_columns, halved_rows, bits, matrix, full_range) {
    const val5 = +first;
    const val6 = +end;
    const val7 = +chroma_first;
    const val8 = +width;
    const val9 = +height;
    const val10 = +halved_columns;
    const val11 = +halved_rows;
    const val12 = +bits;
    const val13 = +matrix;
    const val14 = +full_range;
    let ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3;
    try {
        ptr0 = passArray16ToWasm0(y, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArray16ToWasm0(u, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
        ptr2 = passArray16ToWasm0(v, wasm.__wbindgen_malloc);
        len2 = WASM_VECTOR_LEN;
        ptr3 = passArray32ToWasm0(strides, wasm.__wbindgen_malloc);
        len3 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr3) { wasm.__wbindgen_free(ptr3, len3 * 4, 4); }
        if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 2, 2); }
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 2, 2); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 2, 2); }
        throw e;
    }
    let ret;
    __wbg_call_guard();
    ret = wasm.yuv_rows_to_rgb16(ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, val5, val6, val7, val8, val9, val10, val11, val12, val13, val14);
    if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
    }
    var v15 = getArrayU16FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 2, 2);
    return v15;
}
function __wbg_get_imports() {
    const import0 = {
        __proto__: null,
        __wbg___wbindgen_copy_to_typed_array_680b191e71920dc1: function(arg0, arg1, arg2) {
            new Uint8Array(arg2.buffer, arg2.byteOffset, arg2.byteLength).set(getArrayU8FromWasm0(arg0, arg1));
        },
        __wbg___wbindgen_memory_17a1178bc3328ea3: function() {
            const ret = wasm.memory;
            return ret;
        },
        __wbg___wbindgen_reinit_2fe0d0b9c1cc3c21: function() {
            __wbg_reinit_scheduled = true;
        },
        __wbg___wbindgen_throw_4c88d8bf264fd984: function(arg0, arg1) {
            throw new Error(getStringFromWasm0(arg0, arg1));
        },
        __wbg_call_23089ef18de8d8c3: function() { return handleError(function (arg0, arg1, arg2, arg3, arg4, arg5) {
            const ret = arg0.call(arg1, arg2, arg3, arg4, arg5);
            return ret;
        }, arguments); },
        __wbg_call_fc92fee6137d452d: function() { return handleError(function (arg0, arg1, arg2, arg3) {
            const ret = arg0.call(arg1, arg2, arg3);
            return ret;
        }, arguments); },
        __wbg_error_757e9472f8410341: function(arg0, arg1) {
            let deferred0_0;
            let deferred0_1;
            try {
                deferred0_0 = arg0;
                deferred0_1 = arg1;
                console.error(getStringFromWasm0(arg0, arg1));
            } finally {
                __wbg_call_guard();
                wasm.__wbindgen_free(deferred0_0, deferred0_1, 1);
            }
        },
        __wbg_instanceof_Uint16Array_31430a8f45878be7: function(arg0) {
            let result;
            try {
                result = arg0 instanceof Uint16Array;
            } catch (_) {
                result = false;
            }
            const ret = result;
            return ret;
        },
        __wbg_instanceof_Uint8Array_d7aeb0dcb3108fea: function(arg0) {
            let result;
            try {
                result = arg0 instanceof Uint8Array;
            } catch (_) {
                result = false;
            }
            const ret = result;
            return ret;
        },
        __wbg_length_186163212ffe79c3: function(arg0) {
            const ret = arg0.length;
            return ret;
        },
        __wbg_length_2bed110acaa683b2: function(arg0) {
            const ret = arg0.length;
            return ret;
        },
        __wbg_length_6e9d2869242cabf3: function(arg0) {
            const ret = arg0.length;
            return ret;
        },
        __wbg_new_bb74001155cb8ca8: function() {
            const ret = new Error();
            return ret;
        },
        __wbg_new_from_slice_1ed4a41a79189233: function(arg0, arg1) {
            const ret = new Uint16Array(getArrayU16FromWasm0(arg0, arg1));
            return ret;
        },
        __wbg_new_from_slice_b8daf545a41c6aa0: function(arg0, arg1) {
            const ret = new Uint8Array(getArrayU8FromWasm0(arg0, arg1));
            return ret;
        },
        __wbg_now_463ac581d2fc7ea3: function() {
            const ret = Date.now();
            return ret;
        },
        __wbg_prototypesetcall_13162965d1fe7aa3: function(arg0, arg1, arg2) {
            Uint8Array.prototype.set.call(getArrayU8FromWasm0(arg0, arg1), arg2);
        },
        __wbg_set_669b50d3c3710b6b: function(arg0, arg1, arg2) {
            arg0.set(getArrayU16FromWasm0(arg1, arg2));
        },
        __wbg_set_d0e2abd6ed08e04c: function(arg0, arg1, arg2) {
            arg0.set(getArrayF32FromWasm0(arg1, arg2));
        },
        __wbg_set_feb3714f475485ba: function(arg0, arg1, arg2) {
            arg0.set(getArrayU8FromWasm0(arg1, arg2));
        },
        __wbg_stack_575c4e0918581b9c: function(arg0, arg1) {
            const ret = arg1.stack;
            const ptr1 = passStringToWasm0(ret, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len1 = WASM_VECTOR_LEN;
            getDataViewMemory0().setInt32((arg0 >>> 0) + 4 * 1, len1, true);
            getDataViewMemory0().setInt32((arg0 >>> 0) + 4 * 0, ptr1, true);
        },
        __wbg_subarray_58f388a9247ac0bb: function(arg0, arg1, arg2) {
            const ret = arg0.subarray(arg1 >>> 0, arg2 >>> 0);
            return ret;
        },
        __wbg_subarray_5f379e2a5196a620: function(arg0, arg1, arg2) {
            const ret = arg0.subarray(arg1 >>> 0, arg2 >>> 0);
            return ret;
        },
        __wbg_subarray_7343a34544ab34ea: function(arg0, arg1, arg2) {
            const ret = arg0.subarray(arg1 >>> 0, arg2 >>> 0);
            return ret;
        },
        __wbindgen_generic_0000000000000001: function(arg0) {
            // Cast intrinsic for `F64 -> Externref`.
            const ret = arg0;
            return ret;
        },
        __wbindgen_generic_0000000000000002: function(arg0, arg1) {
            // Cast intrinsic for `Ref(String) -> Externref`.
            const ret = getStringFromWasm0(arg0, arg1);
            return ret;
        },
        __wbindgen_init_externref_table: function() {
            const table = wasm.__wbindgen_externrefs;
            table.set(0, undefined);
            table.set(1024, undefined);
            table.set(1025, null);
            table.set(1026, true);
            table.set(1027, false);
        },
    };
    return {
        __proto__: null,
        "./tiff_wasm_bg.js": import0,
    };
}

function __wbg_call_guard() {
    if (__wbg_reinit_scheduled) {
        __wbg_reset_state();
        return;
    }
}


let __wbg_instance_id = 0;
const ContentsAnswerFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(({ ptr, instance }) => {
    if (instance === __wbg_instance_id) wasm.__wbg_contentsanswer_free(ptr, 1);
});
const CziTileFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(({ ptr, instance }) => {
    if (instance === __wbg_instance_id) wasm.__wbg_czitile_free(ptr, 1);
});
const DecodedArrayFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(({ ptr, instance }) => {
    if (instance === __wbg_instance_id) wasm.__wbg_decodedarray_free(ptr, 1);
});
const DemosaicResultFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(({ ptr, instance }) => {
    if (instance === __wbg_instance_id) wasm.__wbg_demosaicresult_free(ptr, 1);
});
const DicomJpeg2000FrameFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(({ ptr, instance }) => {
    if (instance === __wbg_instance_id) wasm.__wbg_dicomjpeg2000frame_free(ptr, 1);
});
const ExactRgbaCompositeFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(({ ptr, instance }) => {
    if (instance === __wbg_instance_id) wasm.__wbg_exactrgbacomposite_free(ptr, 1);
});
const ExrResultFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(({ ptr, instance }) => {
    if (instance === __wbg_instance_id) wasm.__wbg_exrresult_free(ptr, 1);
});
const ExrZipPlanJsFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(({ ptr, instance }) => {
    if (instance === __wbg_instance_id) wasm.__wbg_exrzipplanjs_free(ptr, 1);
});
const F32RangeResultFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(({ ptr, instance }) => {
    if (instance === __wbg_instance_id) wasm.__wbg_f32rangeresult_free(ptr, 1);
});
const HdrResultFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(({ ptr, instance }) => {
    if (instance === __wbg_instance_id) wasm.__wbg_hdrresult_free(ptr, 1);
});
const HdrScanlinePlanJsFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(({ ptr, instance }) => {
    if (instance === __wbg_instance_id) wasm.__wbg_hdrscanlineplanjs_free(ptr, 1);
});
const HistogramResultFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(({ ptr, instance }) => {
    if (instance === __wbg_instance_id) wasm.__wbg_histogramresult_free(ptr, 1);
});
const ImageStatsFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(({ ptr, instance }) => {
    if (instance === __wbg_instance_id) wasm.__wbg_imagestats_free(ptr, 1);
});
const Jpeg2000SourceFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(({ ptr, instance }) => {
    if (instance === __wbg_instance_id) wasm.__wbg_jpeg2000source_free(ptr, 1);
});
const JpegResultFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(({ ptr, instance }) => {
    if (instance === __wbg_instance_id) wasm.__wbg_jpegresult_free(ptr, 1);
});
const LabelResultFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(({ ptr, instance }) => {
    if (instance === __wbg_instance_id) wasm.__wbg_labelresult_free(ptr, 1);
});
const LowBitPngJsFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(({ ptr, instance }) => {
    if (instance === __wbg_instance_id) wasm.__wbg_lowbitpngjs_free(ptr, 1);
});
const NumpyDatasetFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(({ ptr, instance }) => {
    if (instance === __wbg_instance_id) wasm.__wbg_numpydataset_free(ptr, 1);
});
const PngFramesFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(({ ptr, instance }) => {
    if (instance === __wbg_instance_id) wasm.__wbg_pngframes_free(ptr, 1);
});
const PngResultFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(({ ptr, instance }) => {
    if (instance === __wbg_instance_id) wasm.__wbg_pngresult_free(ptr, 1);
});
const PngRgba8JsFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(({ ptr, instance }) => {
    if (instance === __wbg_instance_id) wasm.__wbg_pngrgba8js_free(ptr, 1);
});
const PsdChannelJsFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(({ ptr, instance }) => {
    if (instance === __wbg_instance_id) wasm.__wbg_psdchanneljs_free(ptr, 1);
});
const PsdChannelListJsFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(({ ptr, instance }) => {
    if (instance === __wbg_instance_id) wasm.__wbg_psdchannellistjs_free(ptr, 1);
});
const PsdCompositeJsFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(({ ptr, instance }) => {
    if (instance === __wbg_instance_id) wasm.__wbg_psdcompositejs_free(ptr, 1);
});
const PsdCompositePlanJsFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(({ ptr, instance }) => {
    if (instance === __wbg_instance_id) wasm.__wbg_psdcompositeplanjs_free(ptr, 1);
});
const RawRangeResultFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(({ ptr, instance }) => {
    if (instance === __wbg_instance_id) wasm.__wbg_rawrangeresult_free(ptr, 1);
});
const RgbaLayerCompositorFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(({ ptr, instance }) => {
    if (instance === __wbg_instance_id) wasm.__wbg_rgbalayercompositor_free(ptr, 1);
});
const RgbaRasterResultFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(({ ptr, instance }) => {
    if (instance === __wbg_instance_id) wasm.__wbg_rgbarasterresult_free(ptr, 1);
});
const SdtViewsFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(({ ptr, instance }) => {
    if (instance === __wbg_instance_id) wasm.__wbg_sdtviews_free(ptr, 1);
});
const StabilityCurveResultFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(({ ptr, instance }) => {
    if (instance === __wbg_instance_id) wasm.__wbg_stabilitycurveresult_free(ptr, 1);
});
const TiffFloatStripPlanJsFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(({ ptr, instance }) => {
    if (instance === __wbg_instance_id) wasm.__wbg_tifffloatstripplanjs_free(ptr, 1);
});
const TiffPreviewInputFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(({ ptr, instance }) => {
    if (instance === __wbg_instance_id) wasm.__wbg_tiffpreviewinput_free(ptr, 1);
});
const TiffPreviewRangeResultFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(({ ptr, instance }) => {
    if (instance === __wbg_instance_id) wasm.__wbg_tiffpreviewrangeresult_free(ptr, 1);
});
const TiffRegionDecoderFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(({ ptr, instance }) => {
    if (instance === __wbg_instance_id) wasm.__wbg_tiffregiondecoder_free(ptr, 1);
});
const TiffRegionJsFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(({ ptr, instance }) => {
    if (instance === __wbg_instance_id) wasm.__wbg_tiffregionjs_free(ptr, 1);
});
const TiffResultFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(({ ptr, instance }) => {
    if (instance === __wbg_instance_id) wasm.__wbg_tiffresult_free(ptr, 1);
});
const TiffStripMetadataJsFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(({ ptr, instance }) => {
    if (instance === __wbg_instance_id) wasm.__wbg_tiffstripmetadatajs_free(ptr, 1);
});
const VolumeDatasetFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(({ ptr, instance }) => {
    if (instance === __wbg_instance_id) wasm.__wbg_volumedataset_free(ptr, 1);
});
const ZarrDatasetFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(({ ptr, instance }) => {
    if (instance === __wbg_instance_id) wasm.__wbg_zarrdataset_free(ptr, 1);
});

function addToExternrefTable0(obj) {
    const idx = wasm.__externref_table_alloc();
    wasm.__wbindgen_externrefs.set(idx, obj);
    return idx;
}

function getArrayF32FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getFloat32ArrayMemory0().subarray(ptr / 4, ptr / 4 + len);
}

function getArrayF64FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getFloat64ArrayMemory0().subarray(ptr / 8, ptr / 8 + len);
}

function getArrayI32FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getInt32ArrayMemory0().subarray(ptr / 4, ptr / 4 + len);
}

function getArrayJsValueFromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    const mem = getDataViewMemory0();
    const result = [];
    for (let i = ptr; i < ptr + 4 * len; i += 4) {
        result.push(wasm.__wbindgen_externrefs.get(mem.getUint32(i, true)));
    }
    wasm.__externref_drop_slice(ptr, len);
    return result;
}

function getArrayU16FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getUint16ArrayMemory0().subarray(ptr / 2, ptr / 2 + len);
}

function getArrayU32FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getUint32ArrayMemory0().subarray(ptr / 4, ptr / 4 + len);
}

function getArrayU8FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getUint8ArrayMemory0().subarray(ptr / 1, ptr / 1 + len);
}

let cachedDataViewMemory0 = null;
function getDataViewMemory0() {
    if (cachedDataViewMemory0 === null || cachedDataViewMemory0.buffer.detached === true || (cachedDataViewMemory0.buffer.detached === undefined && cachedDataViewMemory0.buffer !== wasm.memory.buffer)) {
        cachedDataViewMemory0 = new DataView(wasm.memory.buffer);
    }
    return cachedDataViewMemory0;
}

let cachedFloat32ArrayMemory0 = null;
function getFloat32ArrayMemory0() {
    if (cachedFloat32ArrayMemory0 === null || cachedFloat32ArrayMemory0.byteLength === 0) {
        cachedFloat32ArrayMemory0 = new Float32Array(wasm.memory.buffer);
    }
    return cachedFloat32ArrayMemory0;
}

let cachedFloat64ArrayMemory0 = null;
function getFloat64ArrayMemory0() {
    if (cachedFloat64ArrayMemory0 === null || cachedFloat64ArrayMemory0.byteLength === 0) {
        cachedFloat64ArrayMemory0 = new Float64Array(wasm.memory.buffer);
    }
    return cachedFloat64ArrayMemory0;
}

let cachedInt32ArrayMemory0 = null;
function getInt32ArrayMemory0() {
    if (cachedInt32ArrayMemory0 === null || cachedInt32ArrayMemory0.byteLength === 0) {
        cachedInt32ArrayMemory0 = new Int32Array(wasm.memory.buffer);
    }
    return cachedInt32ArrayMemory0;
}

function getStringFromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return decodeText(getUint8ArrayMemory0().subarray(ptr, ptr + len));
}

let cachedUint16ArrayMemory0 = null;
function getUint16ArrayMemory0() {
    if (cachedUint16ArrayMemory0 === null || cachedUint16ArrayMemory0.byteLength === 0) {
        cachedUint16ArrayMemory0 = new Uint16Array(wasm.memory.buffer);
    }
    return cachedUint16ArrayMemory0;
}

let cachedUint32ArrayMemory0 = null;
function getUint32ArrayMemory0() {
    if (cachedUint32ArrayMemory0 === null || cachedUint32ArrayMemory0.byteLength === 0) {
        cachedUint32ArrayMemory0 = new Uint32Array(wasm.memory.buffer);
    }
    return cachedUint32ArrayMemory0;
}

let cachedUint8ArrayMemory0 = null;
function getUint8ArrayMemory0() {
    if (cachedUint8ArrayMemory0 === null || cachedUint8ArrayMemory0.byteLength === 0) {
        cachedUint8ArrayMemory0 = new Uint8Array(wasm.memory.buffer);
    }
    return cachedUint8ArrayMemory0;
}

function handleError(f, args) {
    try {
        return f.apply(this, args);
    } catch (e) {
        const idx = addToExternrefTable0(e);
        wasm.__wbindgen_exn_store(idx);
    }
}

function isLikeNone(x) {
    return x === undefined || x === null;
}

function passArray16ToWasm0(arg, malloc) {
    const ptr = malloc(arg.length * 2, 2) >>> 0;
    getUint16ArrayMemory0().set(arg, ptr / 2);
    WASM_VECTOR_LEN = arg.length;
    return ptr;
}

function passArray32ToWasm0(arg, malloc) {
    const ptr = malloc(arg.length * 4, 4) >>> 0;
    getUint32ArrayMemory0().set(arg, ptr / 4);
    WASM_VECTOR_LEN = arg.length;
    return ptr;
}

function passArray8ToWasm0(arg, malloc) {
    const ptr = malloc(arg.length * 1, 1) >>> 0;
    getUint8ArrayMemory0().set(arg, ptr / 1);
    WASM_VECTOR_LEN = arg.length;
    return ptr;
}

function passArrayF32ToWasm0(arg, malloc) {
    const ptr = malloc(arg.length * 4, 4) >>> 0;
    getFloat32ArrayMemory0().set(arg, ptr / 4);
    WASM_VECTOR_LEN = arg.length;
    return ptr;
}

function passArrayF64ToWasm0(arg, malloc) {
    const ptr = malloc(arg.length * 8, 8) >>> 0;
    getFloat64ArrayMemory0().set(arg, ptr / 8);
    WASM_VECTOR_LEN = arg.length;
    return ptr;
}

function passStringToWasm0(arg, malloc, realloc) {
    if (realloc === undefined) {
        const buf = cachedTextEncoder.encode(arg);
        const ptr = malloc(buf.length, 1) >>> 0;
        getUint8ArrayMemory0().subarray(ptr, ptr + buf.length).set(buf);
        WASM_VECTOR_LEN = buf.length;
        return ptr;
    }

    let len = arg.length;
    let ptr = malloc(len, 1) >>> 0;

    const mem = getUint8ArrayMemory0();

    let offset = 0;

    for (; offset < len; offset++) {
        const code = arg.charCodeAt(offset);
        if (code > 0x7F) break;
        mem[ptr + offset] = code;
    }
    if (offset !== len) {
        if (offset !== 0) {
            arg = arg.slice(offset);
        }
        ptr = realloc(ptr, len, len = offset + arg.length * 3, 1) >>> 0;
        const view = getUint8ArrayMemory0().subarray(ptr + offset, ptr + len);
        const ret = cachedTextEncoder.encodeInto(arg, view);

        offset += ret.written;
        ptr = realloc(ptr, len, offset, 1) >>> 0;
    }

    WASM_VECTOR_LEN = offset;
    return ptr;
}

let __wbg_reinit_scheduled = false;

function takeFromExternrefTable0(idx) {
    const value = wasm.__wbindgen_externrefs.get(idx);
    wasm.__externref_table_dealloc(idx);
    return value;
}

let cachedTextDecoder = new TextDecoder('utf-8', { ignoreBOM: true });
cachedTextDecoder.decode();
const MAX_SAFARI_DECODE_BYTES = 2146435072;
let numBytesDecoded = 0;
function decodeText(bytes) {
    numBytesDecoded += bytes.length;
    if (numBytesDecoded >= MAX_SAFARI_DECODE_BYTES) {
        cachedTextDecoder = new TextDecoder('utf-8', { ignoreBOM: true });
        cachedTextDecoder.decode();
        numBytesDecoded = bytes.length;
    }
    return cachedTextDecoder.decode(bytes);
}

const cachedTextEncoder = new TextEncoder();

if (!('encodeInto' in cachedTextEncoder)) {
    cachedTextEncoder.encodeInto = function (arg, view) {
        const buf = cachedTextEncoder.encode(arg);
        view.set(buf);
        return {
            read: arg.length,
            written: buf.length
        };
    };
}

let WASM_VECTOR_LEN = 0;

let wasmModule, wasmInstance, wasm;
function __wbg_finalize_init(instance, module) {
    wasmInstance = instance;
    wasm = instance.exports;
    wasmModule = module;
    cachedDataViewMemory0 = null;
    cachedFloat32ArrayMemory0 = null;
    cachedFloat64ArrayMemory0 = null;
    cachedInt32ArrayMemory0 = null;
    cachedUint16ArrayMemory0 = null;
    cachedUint32ArrayMemory0 = null;
    cachedUint8ArrayMemory0 = null;
    wasm.__wbindgen_start();
    return wasm;
}

async function __wbg_load(module, imports) {
    if (typeof Response === 'function' && module instanceof Response) {
        if (!module.ok) {
            throw new Error(`failed to fetch Wasm: ${module.status} ${module.statusText} fetching '${module.url}'`);
        }

        if (typeof WebAssembly.instantiateStreaming === 'function') {
            try {
                return await WebAssembly.instantiateStreaming(module, imports);
            } catch (e) {
                const validResponse = expectedResponseType(module.type);

                if (validResponse && module.headers.get('Content-Type') !== 'application/wasm') {
                    console.warn("`WebAssembly.instantiateStreaming` failed because your server does not serve Wasm with `application/wasm` MIME type. Falling back to `WebAssembly.instantiate` which is slower. Original error:\n", e);

                } else { throw e; }
            }
        }

        const bytes = await module.arrayBuffer();
        return await WebAssembly.instantiate(bytes, imports);
    } else {
        const instance = await WebAssembly.instantiate(module, imports);

        if (instance instanceof WebAssembly.Instance) {
            return { instance, module };
        } else {
            return instance;
        }
    }

    function expectedResponseType(type) {
        switch (type) {
            case 'basic': case 'cors': case 'default': return true;
        }
        return false;
    }
}

function initSync(module) {
    if (wasm !== undefined) return wasm;


    if (module !== undefined) {
        if (Object.getPrototypeOf(module) === Object.prototype) {
            ({module} = module)
        } else {
            console.warn('using deprecated parameters for `initSync()`; pass a single object instead')
        }
    }

    const imports = __wbg_get_imports();
    if (!(module instanceof WebAssembly.Module)) {
        module = new WebAssembly.Module(module);
    }
    const instance = new WebAssembly.Instance(module, imports);
    return __wbg_finalize_init(instance, module);
}

let __wbg_init_promise;
async function __wbg_init(module_or_path) {
    if (wasm !== undefined) return wasm;
    if (__wbg_init_promise === undefined) {
        __wbg_init_promise = __wbg_init_once(module_or_path);
        __wbg_init_promise.catch(() => { __wbg_init_promise = undefined; });
    }
    return __wbg_init_promise;
}

async function __wbg_init_once(module_or_path) {

    if (module_or_path !== undefined) {
        if (Object.getPrototypeOf(module_or_path) === Object.prototype) {
            ({module_or_path} = module_or_path)
        } else {
            console.warn('using deprecated parameters for the initialization function; pass a single object instead')
        }
    }

    if (module_or_path === undefined) {
        module_or_path = new URL('wasm/codec-wasm.wasm', import.meta.url);
    }
    const imports = __wbg_get_imports();

    if (typeof module_or_path === 'string' || (typeof Request === 'function' && module_or_path instanceof Request) || (typeof URL === 'function' && module_or_path instanceof URL)) {
        module_or_path = fetch(module_or_path);
    }

    const { instance, module } = await __wbg_load(await module_or_path, imports);

    return __wbg_finalize_init(instance, module);
}

export { initSync, __wbg_init as default };
