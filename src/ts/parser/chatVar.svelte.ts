import { DBState, selectedCharID } from '../stores.svelte';
import { parseKeyValue } from '../util';
import { createChatVariables } from './chatVarCore';
export const { getChatVar, getChatVarOf, setChatVar, setChatVarOf, getGlobalChatVar } = createChatVariables({ get DBState() { return DBState; }, get selectedCharID() { return selectedCharID; }, get parseKeyValue() { return parseKeyValue; } });
