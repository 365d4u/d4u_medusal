import S3FileProvider from '@medusajs/medusa/file-s3'
import { LocalFileService } from '@medusajs/medusa/file-local'
import { AbstractFileProviderService } from '@medusajs/framework/utils'
import type { FileTypes, ModuleProviderExports } from '@medusajs/framework/types'

export { LocalFileService }

export type S3FileServiceConstructor = new (
  dependencies: { logger: any },
  options: Record<string, any>
) => AbstractFileProviderService & {
  config_: { bucket: string; prefix?: string; [key: string]: any }
  client_: { send: (command: any) => Promise<any> }
  getPresignedUploadUrl(
    fileData: FileTypes.ProviderGetPresignedUploadUrlDTO
  ): Promise<FileTypes.ProviderFileResultDTO>
}

export function resolveS3FileService(
  providerExports: Pick<ModuleProviderExports, 'services'> = S3FileProvider
): S3FileServiceConstructor {
  const services = providerExports?.services
  if (!Array.isArray(services) || !services.length) {
    throw new Error('Unable to resolve S3FileService from @medusajs/medusa/file-s3')
  }
  const service =
    services.find((candidate: any) => candidate?.identifier === 's3') ??
    services.find((candidate: any) => candidate?.name === 'S3FileService') ??
    services[0]
  if (typeof service !== 'function') {
    throw new Error('Resolved s3 file provider service is not a constructor')
  }
  return service as unknown as S3FileServiceConstructor
}
