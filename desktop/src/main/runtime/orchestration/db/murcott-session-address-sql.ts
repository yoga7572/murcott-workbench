import { MURCOTT_SESSION_ADDRESS_PREFIX } from '../../../../shared/agent-session/identity/murcott-session-address-prefix'

/** Format bare ids as session addresses (NULL stays NULL); never strip addresses and risk matching handles or Runs. */
export function murcottSessionAddressSql(murcottSessionIdSql: string): string {
  return `('${MURCOTT_SESSION_ADDRESS_PREFIX}' || ${murcottSessionIdSql})`
}

/** The bare id a session address names, NULL for anything else; comparing ids lets the id index serve. */
export function murcottSessionIdOfAddressSql(addressSql: string): string {
  return `(CASE WHEN substr(${addressSql}, 1, ${MURCOTT_SESSION_ADDRESS_PREFIX.length}) = '${MURCOTT_SESSION_ADDRESS_PREFIX}'
    THEN substr(${addressSql}, ${MURCOTT_SESSION_ADDRESS_PREFIX.length + 1}) END)`
}
