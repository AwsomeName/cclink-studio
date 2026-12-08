import { useEffect, useState } from 'react'
import { agentRoleRefsEqual, type AgentRoleRef, type AgentRoleSummary } from '@shared/agent-role'

const keyOf = (r: AgentRoleRef | null) => (r ? r.roleId + '@' + r.version : '')

export function OwnerRoleSelect({
  value,
  onChange,
}: {
  value: AgentRoleRef | null
  onChange: (ref: AgentRoleRef | null) => void
}) {
  const [roles, setRoles] = useState<AgentRoleSummary[]>([])
  const [error, setError] = useState('')
  useEffect(() => {
    void window.cclinkStudio.agent
      .listRoles()
      .then(setRoles)
      .catch((e) => setError(String(e)))
  }, [])
  const selected = roles.find((r) => agentRoleRefsEqual(r, value))
  return (
    <label>
      类型
      <select
        value={keyOf(value)}
        onChange={(e) => {
          const role = roles.find((r) => keyOf(r) === e.target.value)
          onChange(role ? { roleId: role.roleId, version: role.version } : null)
        }}
      >
        <option value="">不设角色</option>
        {value && (!selected || selected.archived) && (
          <option value={keyOf(value)} disabled>
            {selected?.label ?? value.roleId} · v{value.version}（当前引用）
          </option>
        )}
        {roles
          .filter((r) => !r.archived)
          .map((r) => (
            <option key={keyOf(r)} value={keyOf(r)}>
              {r.label} · v{r.version}
            </option>
          ))}
      </select>
      {error && <small role="alert">角色列表读取失败：{error}</small>}
    </label>
  )
}
