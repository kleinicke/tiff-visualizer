package de.kleinicke.visualizer;

import com.google.gson.Gson;
import org.junit.Test;
import static org.junit.Assert.*;

public class ImageStatusBridgeTest {
    @Test public void usesSharedTextAndVisibilityWithoutRoundingEditableValues() {
        var state = new Gson().fromJson("""
            {"ready":true, "zoom":"fit", "statusItems":[
                {"id":"gamma","text":"γ: 1.0→2.2","visible":false},
                {"id":"normalization","text":"Norm: [1.000e-6, 2.000e-6]","visible":true}
            ],"normalization":{"min":1e-6,"max":2e-6},"gamma":{"in":1,"out":2.2}}
            """, ImageStatusBridge.State.class);
        assertEquals("Norm: [1.000e-6, 2.000e-6]", state.item("normalization").text());
        assertTrue(state.item("normalization").visible());
        assertFalse(state.item("gamma").visible());
        assertNull(state.item("missing"));
        assertEquals(1e-6, state.normalization().min(), 0);
        assertEquals(2e-6, state.normalization().max(), 0);
    }
}
