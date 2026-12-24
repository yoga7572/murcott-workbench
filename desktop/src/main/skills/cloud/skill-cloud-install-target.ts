import type { SkillInstallDestination } from '../../../shared/skills/installation/skill-install-contract'
import type { MurcottRuntimeService } from '../../runtime/murcott-runtime'

export async function classifySkillCloudInstallTarget(
  runtime: MurcottRuntimeService,
  input: { environmentId?: string; destination: SkillInstallDestination }
): Promise<'local' | 'remote'> {
  return input.environmentId || (await runtime.skillInstallDestinationUsesSsh(input.destination))
    ? 'remote'
    : 'local'
}
