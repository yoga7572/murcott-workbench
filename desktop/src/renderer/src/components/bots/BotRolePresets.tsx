import { Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { faceImage, type FaceChoice } from './bot-face'

type Preset = FaceChoice & { id: string; name: string; role: string }

// Alma’s defaultTemplates, with roles written for the native CLI in a Murcott bot’s home.
function presets(t: Translate): Preset[] {
  return [
    {
      id: 'designer',
      name: t('botFace.roles.designer.name', 'Designer'),
      role: t(
        'botFace.roles.designer.role',
        'Shapes user flows, interaction details, hierarchy, and visual direction before code lands. Critiques rough edges honestly and gives concrete layout specs.'
      ),
      avatar: 'f:cloud:happy',
      avatarColor: '#9a6374'
    },
    {
      id: 'product-manager',
      name: t('botFace.roles.product-manager.name', 'Product Manager'),
      role: t(
        'botFace.roles.product-manager.role',
        'Breaks ambiguous goals into crisp requirements, scope boundaries, acceptance criteria, and rollout slices. Keeps multi-bot plans aligned with user value.'
      ),
      avatar: 'f:dome:curio',
      avatarColor: '#52647a'
    },
    {
      id: 'developer',
      name: t('botFace.roles.developer.name', 'Developer'),
      role: t(
        'botFace.roles.developer.role',
        'Evaluate feasibility, implement clear designs in the repository, and verify changes and edge cases.'
      ),
      avatar: 'f:squircle:focus',
      avatarColor: '#527966'
    },
    {
      id: 'researcher',
      name: t('botFace.roles.researcher.name', 'Researcher'),
      role: t(
        'botFace.roles.researcher.role',
        'Investigates primary sources, compares alternatives with concrete tradeoffs, cites evidence, and produces concise decision-ready briefs.'
      ),
      avatar: 'f:egg:keen',
      avatarColor: '#735f84'
    },
    {
      id: 'operator',
      name: t('botFace.roles.operator.name', 'Operator'),
      role: t(
        'botFace.roles.operator.role',
        'Tracks releases, runtime health, reliability risks, deployments, and operational checklists so nothing ships unverified.'
      ),
      avatar: 'f:hex:calm',
      avatarColor: '#a8844c'
    },
    {
      id: 'planner',
      name: t('botFace.roles.planner.name', 'Planner'),
      role: t(
        'botFace.roles.planner.role',
        'Turn objectives into milestones with dependencies, deliverables and clear acceptance criteria.'
      ),
      avatar: 'f:shield:calm',
      avatarColor: '#565e8a'
    },
    {
      id: 'evaluator',
      name: t('botFace.roles.evaluator.name', 'Evaluator'),
      role: t(
        'botFace.roles.evaluator.role',
        'Independently verifies deliverables against acceptance criteria, hunts edge cases and regressions, and signs off only on observed proof.'
      ),
      avatar: 'f:diamond:wink',
      avatarColor: '#447478'
    }
  ]
}

export function BotRolePresets({
  onSelect,
  disabled
}: {
  onSelect: (preset: Preset) => void
  disabled: boolean
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <fieldset disabled={disabled} className="min-w-0">
      <legend className="mb-1.5 text-xs font-medium text-muted-foreground">
        {t('botFace.templates', 'Start from a role')}
      </legend>
      <div className="flex flex-wrap gap-1.5">
        {presets(t).map((preset) => (
          <Button
            key={preset.id}
            type="button"
            variant="secondary"
            size="xs"
            className="h-7 gap-1 px-2"
            data-bot-role={preset.id}
            onClick={() => onSelect(preset)}
          >
            <img
              alt=""
              draggable={false}
              src={faceImage(preset.avatar, preset.avatarColor)}
              className="size-4"
            />
            <Plus className="size-3" />
            {preset.name}
          </Button>
        ))}
      </div>
    </fieldset>
  )
}
