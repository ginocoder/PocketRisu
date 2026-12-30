import { getChatVar, getGlobalChatVar } from '../parser/chatVar.svelte';
import { createArithmetic } from './arithmeticCore';
export const { calcString } = createArithmetic(key => getChatVar(key), key => getGlobalChatVar(key));
