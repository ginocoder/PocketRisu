const { readFileSync, existsSync } = require('node:fs');
const path = require('node:path');
const { Tokenizer } = require('@mlc-ai/web-tokenizers');
let pending;
async function loadDeepSeekTokenizer(root = path.resolve(__dirname, '../..')) {
    if (!pending) {
        pending = (async () => {
            // Same package, WASM and JSON as the browser. The package's UMD
            // output needs the narrow package.json CommonJS patch in patches/.
            const source = path.join(root, 'public/token/deepseek/tokenizer.json');
            const bytes = readFileSync(existsSync(source) ? source : path.join(root, 'dist/token/deepseek/tokenizer.json'));
            return Tokenizer.fromJSON(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
        })();
        pending.catch(() => { pending = null; });
    }
    return pending;
}
module.exports = { loadDeepSeekTokenizer };
