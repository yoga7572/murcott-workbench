import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import type { TaskLineState, TaskSeat } from './task-contract'

/** The seats that can be given work: the host names the others in `setup`. */
export function usableSeats(state: TaskLineState): TaskSeat[] {
  const broken = new Set(
    state.setup
      .filter((gap) => gap.code === 'seat_cli_missing' || gap.code === 'seat_env_blocked')
      .map((gap) => gap.seat)
  )
  return state.seats.filter((seat) => !broken.has(seat.name))
}

export function SeatSelect({
  label,
  seats,
  value,
  disabled,
  onChange
}: {
  label: string
  seats: readonly TaskSeat[]
  value: string
  disabled?: boolean
  onChange: (seat: string) => void
}): React.JSX.Element {
  return (
    <Select value={value} disabled={disabled} onValueChange={onChange}>
      <SelectTrigger size="sm" aria-label={label}>
        <SelectValue placeholder={label} />
      </SelectTrigger>
      <SelectContent>
        {seats.map((seat) => (
          <SelectItem key={seat.id} value={seat.id}>
            {seat.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
