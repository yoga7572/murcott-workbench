import { translate } from '@/i18n/i18n'
import {
  NATIVE_CHAT_MURCOTT_STOP_COPY as COPY,
  type NativeChatMurcottStopCopyId,
  type NativeChatMurcottStopSay
} from '../../../../../../shared/native-chat/transcript/continuation/native-chat-murcott-stop-words'

const PIECES: Record<NativeChatMurcottStopCopyId, (machine: string | undefined) => string> = {
  update: (machine) =>
    translate('components.native-chat.notices.murcottStopUpdate', COPY.update, { machine }),
  quit: (machine) =>
    translate('components.native-chat.notices.murcottStopQuit', COPY.quit, { machine }),
  crash: (machine) =>
    translate('components.native-chat.notices.murcottStopCrash', COPY.crash, { machine }),
  reboot: (machine) =>
    translate('components.native-chat.notices.murcottStopReboot', COPY.reboot, { machine }),
  rebootUnnamed: () =>
    translate('components.native-chat.notices.murcottStopRebootUnnamed', COPY.rebootUnnamed),
  remote: (machine) =>
    translate('components.native-chat.notices.murcottStopRemote', COPY.remote, { machine }),
  canContinue: () =>
    translate('components.native-chat.notices.murcottStopCanContinue', COPY.canContinue),
  unnamedServer: () =>
    translate('components.native-chat.notices.murcottStopUnnamedServer', COPY.unnamedServer)
}

export const sayNativeChatMurcottStopTranslated: NativeChatMurcottStopSay = (id, machine) =>
  PIECES[id](machine)
