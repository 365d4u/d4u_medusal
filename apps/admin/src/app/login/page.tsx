import { getPublicIamConfig } from '@/lib/bff/iam-config'
import { LoginForm } from './login-form'

export const dynamic = 'force-dynamic'

export default async function LoginPage() {
  // Render the actual IAM link in the first response, even if hydration is delayed.
  const iamConfig = await getPublicIamConfig()
  return <LoginForm iamConfig={iamConfig} />
}
