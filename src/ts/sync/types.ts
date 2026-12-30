export interface ChangeBatch {
    epoch: string
    sequence: number
    reset: boolean
    changes: { id: number; kind: string; characterId: string; chatId: string }[]
}
