import { initSummaryEditor } from './summary-editor.js'
import { initSessionDatesFlow } from './summary-sessions.js'
import { initPlanUi } from './summary-plan.js'
import { api } from './api.js'

export function initSummaryUi(context) {
  const { state, esc } = context
  let editor
  const plan = initPlanUi({
    state,
    esc,
    todayStr: context.todayStr,
    reload: context.reload,
    prepareForPlan: async () => {
      if (state.summaryEntries?.length) {
        await editor.saveDirtyEntries()
        editor.renderSummaryEntries(state.summaryEntries)
      }
    },
  })
  editor = initSummaryEditor({ state, esc })
  initSessionDatesFlow({ state, esc, showSummary: editor.showSummary })
  document.getElementById('summary-plan').onclick = plan.generatePlan
}
