// Reuse PocketRisu's existing decoder; no arbitrary URL fetching or new native
// image dependency. Metadata is bounded before forcing pixel decoding.
let decoder;
async function validateImage(bytes) {
    if (!decoder) decoder = require('wasm-vips')().catch(error => { decoder = null; throw error; });
    let image;
    try {
        const vips = await decoder;
        image = vips.Image.newFromBuffer(bytes);
        if (image.width < 1 || image.height < 1 || image.width > 8192 || image.height > 8192 || image.width * image.height > 16_000_000) {
            throw Object.assign(Error('INVALID_IMAGE'), { imageReason: 'dimension-limit' });
        }
        // Force lazy input decoding, rejecting truncated/corrupt files before
        // forwarding them to the provider. Never retain decoded pixels.
        image.avg();
    } catch (error) { throw Object.assign(Error('INVALID_IMAGE'), { imageReason: error.imageReason === 'dimension-limit' ? 'dimension-limit' : 'decode-failed' }); }
    finally { image?.delete(); }
}
module.exports = { validateImage };
