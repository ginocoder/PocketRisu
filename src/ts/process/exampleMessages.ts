import { risuChatParser } from './scripts';
import { createExampleMessages } from './exampleMessagesCore';
export const { exampleMessage } = createExampleMessages((...args) => risuChatParser(...args));
