import { DeleteObjectCommand } from '@aws-sdk/client-s3'
import type { FileTypes, Logger } from '@medusajs/framework/types'
import { AbstractFileProviderService, MedusaError } from '@medusajs/framework/utils'
import { LocalFileService, resolveS3FileService } from '../../lib/medusa-file-providers'
import type { R2FileOptions } from '../../lib/media-storage'

const S3FileService = resolveS3FileService()

class ScopedR2Client extends S3FileService {
  owns(key: string) {
    const prefix = this.config_.prefix
    return typeof key === 'string' && !!prefix && key.startsWith(prefix) &&
      key.slice(prefix.length).split('/').every(part =>
        part !== '' && part !== '.' && part !== '..' && !/[\\\x00-\x1f\x7f]/.test(part))
  }

  private checkFilename(filename?: string) {
    if (!filename || !this.owns((this.config_.prefix ?? '') + filename)) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, 'Invalid upload filename. Rename the file and try again.')
    }
  }

  async upload(file: FileTypes.ProviderUploadFileDTO) {
    this.checkFilename(file?.filename)
    return super.upload(file)
  }

  async getUploadStream(file: FileTypes.ProviderUploadStreamDTO) {
    this.checkFilename(file?.filename)
    return super.getUploadStream(file)
  }

  async getPresignedUploadUrl(file: FileTypes.ProviderGetPresignedUploadUrlDTO) {
    this.checkFilename(file?.filename)
    return super.getPresignedUploadUrl(file)
  }

  async delete(files: FileTypes.ProviderDeleteFileDTO | FileTypes.ProviderDeleteFileDTO[]) {
    for (const file of Array.isArray(files) ? files : [files]) {
      await this.client_.send(new DeleteObjectCommand({ Bucket: this.config_.bucket, Key: file.fileKey }))
    }
  }
}

function safeLocalPath(key?: string) {
  return typeof key === 'string' && !/[\\:\x00-\x1f\x7f]/.test(key) &&
    key.split('/').every(segment => segment.length > 0 && segment !== '.' && segment !== '..')
}

function isExistingLocalKey(key: string) {
  // Native LocalFileService generates [relative directory]/[private-]<timestamp>-<basename>.
  return safeLocalPath(key) && !/^(?:test_c365|c365)\/medusa(?:-private)?\//.test(key) &&
    /^(?:private-)?\d{13}-.+$/.test(key.split('/').pop() ?? '')
}

export default class R2FileProvider extends AbstractFileProviderService {
  static identifier = 'r2'

  private readonly publicFiles: ScopedR2Client
  private readonly privateFiles?: ScopedR2Client
  private readonly existingLocalFiles?: LocalFileService

  constructor(dependencies: { logger: Logger }, options: R2FileOptions) {
    super()
    this.publicFiles = new ScopedR2Client(dependencies, options.publicFiles)
    this.privateFiles = options.privateFiles ? new ScopedR2Client(dependencies, options.privateFiles) : undefined
    this.existingLocalFiles = options.existingLocalFiles ? new LocalFileService(dependencies, options.existingLocalFiles) : undefined
  }

  private uploadClient(file: { access?: 'public' | 'private'; mimeType?: string; filename?: string }) {
    if (file?.access === 'public' && /^(image|video)\//i.test(file.mimeType ?? '')) return this.publicFiles
    if (this.existingLocalFiles) {
      if (!safeLocalPath(file?.filename)) {
        throw new MedusaError(MedusaError.Types.INVALID_DATA, 'Invalid Medusa local filename')
      }
      return this.existingLocalFiles
    }
    if (file?.access === 'public') {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, 'Select an image or video for public upload.')
    }
    if (!this.privateFiles) {
      throw new MedusaError(MedusaError.Types.NOT_ALLOWED, 'Private Medusa storage is not configured')
    }
    return this.privateFiles
  }

  private keyClient(key: string) {
    if (this.publicFiles.owns(key)) return this.publicFiles
    if (this.privateFiles?.owns(key)) return this.privateFiles
    if (this.existingLocalFiles && isExistingLocalKey(key)) return this.existingLocalFiles
    throw new MedusaError(MedusaError.Types.INVALID_DATA, 'This file is outside the store media library.')
  }

  async upload(file: FileTypes.ProviderUploadFileDTO) {
    return this.uploadClient(file).upload(file)
  }

  async getUploadStream(file: FileTypes.ProviderUploadStreamDTO) {
    return this.uploadClient(file).getUploadStream(file)
  }

  async getPresignedUploadUrl(file: FileTypes.ProviderGetPresignedUploadUrlDTO) {
    return this.uploadClient(file).getPresignedUploadUrl(file)
  }

  async getPresignedDownloadUrl(file: FileTypes.ProviderGetFileDTO) {
    return this.keyClient(file.fileKey).getPresignedDownloadUrl(file)
  }

  async getDownloadStream(file: FileTypes.ProviderGetFileDTO) {
    return this.keyClient(file.fileKey).getDownloadStream(file)
  }

  async getAsBuffer(file: FileTypes.ProviderGetFileDTO) {
    return this.keyClient(file.fileKey).getAsBuffer(file)
  }

  async delete(files: FileTypes.ProviderDeleteFileDTO | FileTypes.ProviderDeleteFileDTO[]) {
    const operations = (Array.isArray(files) ? files : [files])
      .map(file => ({ file, client: this.keyClient(file.fileKey) }))
    for (const { file, client } of operations) {
      await client.delete(file)
    }
  }
}
