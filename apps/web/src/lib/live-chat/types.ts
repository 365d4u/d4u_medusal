import type {
  ChatBootstrap,
  ChatEditRequest,
  ChatEditResponse,
  ChatMediaUrlResponse,
  ChatPage,
  ChatPresenceRequest,
  ChatPresenceResponse,
  ChatReaction,
  ChatReactionRequest,
  ChatReactionResponse,
  ChatRead,
  ChatRecallResponse,
  ChatReplyTo,
  ChatSend,
  ChatSessionResponse,
  ChatStreamEvent,
  ChatUploadComplete,
  ChatUploadPrepare,
  LiveChatClientPlatform,
  LiveChatPresenceStatus,
  LiveChatPresenceSurface,
  OmniChatMessage,
} from '@d4u/contracts/live-chat'

export type {
  ChatBootstrap,
  ChatEditRequest,
  ChatEditResponse,
  ChatMediaUrlResponse,
  ChatPage,
  ChatPresenceRequest,
  ChatPresenceResponse,
  ChatReaction,
  ChatReactionRequest,
  ChatReactionResponse,
  ChatRead,
  ChatRecallResponse,
  ChatReplyTo,
  ChatSend,
  ChatSessionResponse,
  ChatStreamEvent,
  ChatUploadComplete,
  ChatUploadPrepare,
  LiveChatClientPlatform,
  LiveChatPresenceStatus,
  LiveChatPresenceSurface,
  OmniChatMessage,
}

export type LiveChatEditRecallConfig = NonNullable<ChatBootstrap['editRecall']>

export type LiveChatPresenceVisibility = 'visible' | 'hidden'

export interface AggregatedReactionPill {
  emoji: string
  count: number
  reactedByCustomer: boolean
  reactedBySupport: boolean
}

export type LiveChatChannel = OmniChatMessage['channel']
export type LiveChatChannelFilter = 'all' | LiveChatChannel
export type LiveChatAttachment = OmniChatMessage['attachments'][number]
export type LiveChatDeliveryStatus = OmniChatMessage['deliveryStatus']
export type LiveChatMimeType = ChatUploadPrepare['mime_type']

export interface LiveChatProductContext {
  productId?: string
  orderId?: string
  handle?: string
  title?: string
  imageUrl?: string
  priceLabel?: string
  href?: string
}

export interface LiveChatLocalPreview {
  uploadId: string
  objectUrl: string
}

export interface ClientChatMessage extends OmniChatMessage {
  clientMessageId?: string
  localStatus?: 'sending' | 'failed'
  localError?: string
  localPreviews?: LiveChatLocalPreview[]
  localProductCard?: LiveChatProductContext
}

export interface LiveChatPendingUpload {
  localId: string
  fileName: string
  mimeType: LiveChatMimeType
  mediaType: 'image' | 'video'
  sizeBytes: number
  previewUrl: string
  status: 'preparing' | 'uploading' | 'completing' | 'ready' | 'error'
  progress: number
  uploadId?: string
  error?: string
}

export interface ActiveChatSession {
  token: string
  expiresAt: string
  expiresAtMs: number
  apiBaseUrl: string
}

export type ChatSessionProbeResult =
  | { status: 'enabled'; session: ActiveChatSession }
  | { status: 'disabled' }
  | { status: 'order_required'; message?: string }
  | { status: 'forbidden' }
  | { status: 'unauthenticated' }
  | { status: 'unavailable' }

export type LiveChatAvailability =
  | 'idle'
  | 'loading'
  | 'enabled'
  | 'disabled'
  | 'order_required'
  | 'forbidden'
  | 'guest'
  | 'unavailable'
