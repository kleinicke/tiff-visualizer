/* Writes raw samples as JPEG XR through jxrlib, with a pixel format, alpha mode
 * and bitstream order of choice. See generate.py. */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <JXRGlue.h>

#define CHECK(call)                                              \
    do {                                                         \
        ERR result = (call);                                     \
        if (result < 0) {                                        \
            fprintf(stderr, "%s: %ld\n", #call, (long)result);   \
            return 1;                                            \
        }                                                        \
    } while (0)

int main(int argc, char **argv)
{
    if (argc != 10) {
        fprintf(stderr, "usage: encode in.raw out.jxr guid width height stride alpha color frequency\n");
        return 2;
    }
    int width = atoi(argv[4]), height = atoi(argv[5]), stride = atoi(argv[6]);
    PKPixelFormatGUID guid;
    for (int i = 0; i < 16; i++) {
        unsigned byte;
        sscanf(argv[3] + 2 * i, "%2x", &byte);
        ((U8 *)&guid)[i] = (U8)byte;
    }
    size_t size = (size_t)stride * height;
    U8 *samples = calloc(size + 64, 1);
    FILE *file = fopen(argv[1], "rb");
    if (!file || fread(samples, 1, size, file) != size) {
        return 2;
    }
    fclose(file);

    PKFactory *factory = NULL;
    PKCodecFactory *codecs = NULL;
    PKImageEncode *encoder = NULL;
    struct WMPStream *stream = NULL;
    CHECK(PKCreateFactory(&factory, PK_SDK_VERSION));
    CHECK(PKCreateCodecFactory(&codecs, WMP_SDK_VERSION));
    CHECK(factory->CreateStreamFromFilename(&stream, argv[2], "wb"));
    CHECK(codecs->CreateCodec(&IID_PKImageWmpEncode, (void **)&encoder));

    CWMIStrCodecParam param;
    memset(&param, 0, sizeof param);
    param.cfColorFormat = atoi(argv[8]);
    param.bdBitDepth = BD_LONG;
    param.bfBitstreamFormat = atoi(argv[9]) ? FREQUENCY : SPATIAL;
    param.bProgressiveMode = atoi(argv[9]);
    param.olOverlap = OL_ONE;
    param.sbSubband = SB_ALL;
    param.uAlphaMode = (U8)atoi(argv[7]);
    param.uiDefaultQPIndex = param.uiDefaultQPIndexAlpha = 1; /* lossless */
    CHECK(encoder->Initialize(encoder, stream, &param, sizeof param));
    encoder->WMP.wmiSCP.uiDefaultQPIndex = 1;
    encoder->WMP.wmiSCP_Alpha.uiDefaultQPIndex = 1;
    CHECK(encoder->SetPixelFormat(encoder, guid));
    CHECK(encoder->SetSize(encoder, width, height));
    CHECK(encoder->SetResolution(encoder, 96, 96));
    CHECK(encoder->WritePixels(encoder, height, samples, stride));
    CHECK(encoder->Release(&encoder));
    return 0;
}
