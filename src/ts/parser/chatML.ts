import { risuChatParser } from './parser.svelte';
import { createChatMLParser } from './chatMLCore';
export const { parseChatML } = createChatMLParser((...args) => risuChatParser(...args));
