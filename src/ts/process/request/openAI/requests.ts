import { traceDiagnosticRequest } from '../../requestDiagnostics';
import { language } from "src/lang"
import { notifyError } from "src/ts/alert";
import { getDatabase } from "src/ts/storage/database.svelte"
import { LLMFlags, LLMFormat } from "src/ts/model/modellist"
import { strongBan, tokenizeNum } from "src/ts/tokenizer"
import { getFreeOpenRouterModels } from "src/ts/model/openrouter"
import { fetchNative, globalFetch, textifyReadableStream } from "src/ts/globalApi.svelte"
import { isLocalNetworkUrl } from "src/ts/network/localNetwork"
import { simplifySchema } from "src/ts/util"
import { extractJSON, getOpenAIJSONSchema } from "../../templates/jsonSchema"
import { applyChatTemplate } from "../../templates/chatTemplate"
import { supportsInlayImage } from "../../files/inlays"
import { callTool, decodeToolCall, encodeToolCall } from "../../mcp/mcp"
import type { RequestDataArgumentExtended, requestDataResponse, StreamResponseChunk } from '../request'
import { toLogSource } from '../logSource'
import { applyAdditionalParameters, applyParameters, getAdditionalParameters } from '../shared'
import type { Contents, OpenAIChatExtra, OpenAIChatFull, ResponseInputItem, ResponseItem, ResponseOutputItem, ToolCall } from './types'
import { createOpenAIRequests } from './requestCore';
const providerRuntime = createOpenAIRequests({
    get language() { return language; },
    get notifyError() { return notifyError; },
    get getDatabase() { return getDatabase; },
    get LLMFlags() { return LLMFlags; },
    get LLMFormat() { return LLMFormat; },
    get strongBan() { return strongBan; },
    get tokenizeNum() { return tokenizeNum; },
    get getFreeOpenRouterModels() { return getFreeOpenRouterModels; },
    fetchNative: (url, options) => traceDiagnosticRequest(options?.chatId, 'headers', () => fetchNative(url, options), result => result.status),
    globalFetch: (url, options) => traceDiagnosticRequest(options?.chatId, 'body', () => globalFetch(url, options), result => result.status),
    get textifyReadableStream() { return textifyReadableStream; },
    get isLocalNetworkUrl() { return isLocalNetworkUrl; },
    get simplifySchema() { return simplifySchema; },
    get extractJSON() { return extractJSON; },
    get getOpenAIJSONSchema() { return getOpenAIJSONSchema; },
    get applyChatTemplate() { return applyChatTemplate; },
    get supportsInlayImage() { return supportsInlayImage; },
    get callTool() { return callTool; },
    get decodeToolCall() { return decodeToolCall; },
    get encodeToolCall() { return encodeToolCall; },
    get toLogSource() { return toLogSource; },
    get applyAdditionalParameters() { return applyAdditionalParameters; },
    get applyParameters() { return applyParameters; },
    get getAdditionalParameters() { return getAdditionalParameters; },
    clone: value => safeStructuredClone(value), log: (...args) => console.log(...args),
});
export const { requestOpenAI, requestOpenAILegacyInstruct, requestOpenAIResponseAPI } = providerRuntime;
