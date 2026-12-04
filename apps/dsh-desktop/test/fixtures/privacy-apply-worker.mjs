import { readPrivacyPolicy } from '../../src/runtime-privacy-policy.mjs'
import { createDesktopPrivacyService } from '../../src/runtime-privacy-service.mjs'

const { home, change, repair } = JSON.parse(process.argv[2])
const service = await createDesktopPrivacyService(home, readPrivacyPolicy(home, true), true, {}, () => undefined)
service.attach(() => undefined, () => new Promise(() => {
  if (process.send) process.send('applying')
}))
process.on('message', () => {})
if (repair) await service.api.repairApplication()
else await service.api.update(change)
await service.close()
