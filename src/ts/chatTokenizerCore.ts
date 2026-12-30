import type { OpenAIChat, MultiModal } from './process/characterPipelineCore';
export function createChatTokenizer(runtime: { encode: typeof import('./tokenizer').encode; getDatabase: typeof import('./storage/database.svelte').getDatabase; supportsInlayImage: typeof import('./process/files/inlays').supportsInlayImage }) {
class ChatTokenizer {

    private chatAdditionalTokens:number
    private useName:'name'|'noName'
    private modelId?:string

    // `modelId`: the classic model the counted prompt is sent to; defaults to
    // the global db.aiModel inside runtime.encode.
    constructor(chatAdditionalTokens:number, useName:'name'|'noName', modelId?:string){
        this.chatAdditionalTokens = chatAdditionalTokens
        this.useName = useName
        this.modelId = modelId
    }
    async tokenizeChat(data:OpenAIChat, args:{
        countThoughts?:boolean,
    } = {}) {
        let encoded = (await runtime.encode(data.content, this.modelId)).length + this.chatAdditionalTokens
        if(data.name && this.useName ==='name'){
            encoded += (await runtime.encode(data.name, this.modelId)).length + 1
        }
        if(data.multimodals && data.multimodals.length > 0){
            for(const multimodal of data.multimodals){
                encoded += await this.tokenizeMultiModal(multimodal)
            }
        }
        if(data.thoughts && data.thoughts.length > 0 && args.countThoughts){
            for(const thought of data.thoughts){
                encoded += (await runtime.encode(thought, this.modelId)).length + 1
            }
        }
        return encoded
    }
    async tokenizeChats(data:OpenAIChat[]){
        let encoded = 0
        for(const chat of data){
            encoded += await this.tokenizeChat(chat)
        }
        return encoded
    }

    tokenizeMultiModal(data:MultiModal){
        const db = runtime.getDatabase()
        if(!runtime.supportsInlayImage()){
            return this.chatAdditionalTokens
        }
        if(db.gptVisionQuality === 'low'){
            return 87
        }

        let encoded = this.chatAdditionalTokens
        let height = data.height ?? 0
        let width = data.width ?? 0

        if(height === width){
            if(height > 768){
                height = 768
                width = 768
            }
        }
        else if(height > width){
            if(width > 768){
                width = 768
                height = height * (768 / width)
            }
        }
        else{
            if(height > 768){
                height = 768
                width = width * (768 / height)
            }
        }

        const chunkSize = Math.ceil(width / 512) * Math.ceil(height / 512)
        encoded += chunkSize * 2
        encoded += 85

        return encoded
    }
    
}


return { ChatTokenizer };
}
