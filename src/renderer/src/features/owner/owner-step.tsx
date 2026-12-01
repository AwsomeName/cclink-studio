import type { ReactNode } from 'react'
import { STATE_LABEL } from './affair-plan'
import type { ActTier, Lane } from './affair-flow'
import { TierTag, originLabel, type FlowStep } from './owner-flow'

export type StepAction = {
  label: string
  tier: ActTier
  run: () => void
  primary?: boolean
  disabled?: boolean
  hint?: string
}

/**
 * One step of the flow, opened from the swimlanes: what you can do about it (each action with its
 * tier), what it was planned to do, how it ran, and what it produced.
 */
export function StepDoc({
  step,
  index,
  lane,
  actions,
  ran,
  produced,
  ask,
}: {
  step: FlowStep | undefined
  index: number
  lane?: Lane
  actions: StepAction[]
  ran?: ReactNode
  produced?: ReactNode
  ask: (prefix: string) => void
}) {
  if (!step)
    return (
      <section className="own-doc">
        <p>这一步已不在当前流程里（例如计划已按约定拆成具体委托）。在底栏流程里重新选一步。</p>
      </section>
    )
  const origin = originLabel(step)
  return (
    <section className="own-doc own-step-doc" data-owner-step={step.key}>
      <small className="own-crumb">
        流程 › 第 {index + 1} 步 · {lane?.label ?? step.who}
      </small>
      <div className="own-agree-head">
        <h3>{step.title}</h3>
        <span className={'own-st ' + step.state}>
          {step.planned ? '计划' : (step.stateLabel ?? STATE_LABEL[step.state])}
        </span>
        {origin && <span className="own-node-origin">{origin}</span>}
      </div>
      {step.origin === 'added' && step.reason && (
        <p className="own-step-why">Owner 追加这一步的原因：{step.reason}</p>
      )}
      <section className="own-agree-sec">
        <h4>
          能做什么<small>每个操作都标明：立即生效、Owner 调整，还是需要你确认</small>
        </h4>
        <div className="own-step-acts">
          {actions.map((x) => (
            <div key={x.label} className="own-step-act">
              <button
                className={x.primary ? 'own-primary' : ''}
                disabled={x.disabled}
                onClick={x.run}
              >
                {x.label}
              </button>
              <TierTag t={x.tier} />
              {x.hint && <small>{x.hint}</small>}
            </div>
          ))}
          {!step.planned && (
            <div className="own-step-act">
              <button onClick={() => ask('关于第 ' + (index + 1) + ' 步「' + step.title + '」：')}>
                让 Owner 换个做法…
              </button>
              <TierTag t="owner" />
              <small>约定内 Owner 直接改流程；超出约定的会写成修改稿等你确认</small>
            </div>
          )}
        </div>
      </section>
      <section className="own-agree-sec">
        <h4>计划</h4>
        <dl className="own-kv">
          <dt>谁做</dt>
          <dd>
            {step.who} · {step.runtime}
            <small>{step.why}</small>
          </dd>
          <dt>给它看</dt>
          <dd>{step.sees.join('、')}</dd>
          <dt>能用的能力</dt>
          <dd>{step.can.join('、')}</dd>
          <dt>完成条件</dt>
          <dd>{step.done}</dd>
          <dt>写回</dt>
          <dd>{step.out}</dd>
        </dl>
      </section>
      <section className="own-agree-sec">
        <h4>执行</h4>
        {step.planned ? (
          <p>还没开始。确认约定后，Owner 会把这一步拆成具体委托再派出。</p>
        ) : (
          <>
            <dl className="own-kv">
              <dt>状态</dt>
              <dd>
                {step.stateLabel ?? STATE_LABEL[step.state]}
                {step.note && <small>{step.note}</small>}
              </dd>
              {step.run && (
                <>
                  <dt>运行</dt>
                  <dd className="own-path">{step.run}</dd>
                </>
              )}
            </dl>
            {ran}
          </>
        )}
      </section>
      {produced && (
        <section className="own-agree-sec">
          <h4>产出</h4>
          {produced}
        </section>
      )}
    </section>
  )
}
