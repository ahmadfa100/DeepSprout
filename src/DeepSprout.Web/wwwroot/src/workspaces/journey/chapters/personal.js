/* Chapter 8 · Personal Individual journey (§4–§12, §21.1, §21.4 K, D04–D09, D43, D46). */
export default f => ({
  id: 'personal', n: 8, title: 'Personal Individual journey', short: 'Personal journey',
  layout: { individual: [200, 270], setup: [500, 270], starting: [500, 270], plan: [800, 270], garden: [500, 120], practice: [200, 420], 'practice.2': [400, 420], 'practice.3': [600, 420], 'practice.4': [800, 420], routine: [300, 270], flower: [700, 270], shield: [300, 420], 'shield.2': [700, 420], insights: [800, 270], explore: [300, 420], community: [700, 420], coach: [800, 120], rep: [800, 420] },
  steps: [
    {
      id: 'pers-start', overview: true,
      title: 'A more intentional start',
      summary: 'A new Individual meets Azm, answers six quick setup questions about goals, distractions, scrolling and offline life, then watches or skips the HeroReels story and reaches Home at Journey Level 1.',
      brief: 'Meet Azm, answer six setup questions, then watch or skip the story.',
      show: ['individual', 'setup'],
      at: { individual: [300, 270], setup: [700, 270] },
      edges: ['individual>setup'], flows: ['individual>setup'], token: 'spark',
      note: { kind: 'info', title: 'Useful questions only', text: 'Setup answers personalise the plan and reflect each person’s preferences.' },
      details: {
        what: 'The Individual completed the six-question setup and story handoff.',
        who: 'The Individual.',
        changed: 'Private preferences and self-reported context for the preliminary Week 1 plan.',
        visible: 'Only the Individual. Progress is saved at every meaningful stage.',
        rules: ['The six answers are personalization inputs, not cognitive scores.', 'Watching or skipping HeroReels leads to Home at Journey Level 1.', 'One small personal offline commitment is required before explicit plan activation.'],
        where: ['onboarding.html']
      },
      spec: ['§4.1', '§4.2', '§4.3', 'D04'], scenarios: ['A']
    },
    {
      id: 'pers-activate',
      title: 'Starting Point, plan preview, activation',
      summary: 'Home offers a preliminary Week 1 plan from the six setup answers. Starting Point lets the Individual review and explicitly activate the plan.',
      show: ['individual', 'starting', 'plan'],
      edges: ['individual>starting', 'starting>plan'], flows: ['individual>starting', 'starting>plan'], sequence: true, token: 'map',
      status: { plan: ['Preview', 'Active'] },
      note: { kind: 'event', title: 'Plan activated', text: 'The Individual explicitly accepts the preview and offline commitment. A 28-day cycle is the configurable default, with only Week 1 detailed.' },
      details: {
        what: 'The first Recovery Plan was activated.',
        who: 'The Individual, after reviewing the preview.',
        changed: 'Recovery Plan Draft → Preview → Active; first cycle and Week 1 schedule.',
        visible: 'Home, Recovery Plan and Activities.',
        rules: ['Six questions → HeroReels → Home at Journey Level 1.', 'Activation requires the person to review and accept the plan preview and offline commitment.', '28 days is a product default, not a promise of recovery.'],
        where: ['src/pages/member/onboarding/starting-point.html', 'recovery-plan.html', 'index.html']
      },
      spec: ['§4.5', '§5.1', '§5.7', 'D04'], scenarios: ['A']
    },
    {
      id: 'pers-week',
      title: 'Weekly Review shapes the next week',
      summary: 'Around each week’s end, a light Weekly Review shows verified, reported and missing data separately, asks one or two simple questions and proposes the next detailed week.',
      show: ['individual', 'plan'],
      at: { individual: [300, 270], plan: [700, 270] },
      edges: ['individual>plan'], flows: ['individual>plan'], token: 'check',
      status: { plan: ['Week 1', 'Week 2'] },
      note: { kind: 'info', title: 'Future-only changes', text: 'Adjusting the plan changes future commitments only. History and earned rewards never disappear. A skipped review continues conservatively.' },
      details: {
        what: 'The Individual reviewed their week and accepted the next one.',
        who: 'The Individual.',
        changed: 'A plan revision with reason and dates; the next week’s detailed schedule.',
        visible: 'Recovery Plan and Home.',
        rules: ['Accept Next Week, Keep Current Pace or Adjust; never silently raise difficulty (§5.5).', 'Missed days are neutral, not relapse (§5.6).', 'Weekly Review sets the next week’s plan.'],
        where: ['weekly-review.html', 'recovery-plan.html']
      },
      spec: ['§5.2', '§5.5', '§5.6'], scenarios: ['A']
    },
    {
      id: 'pers-practice', overview: true,
      title: 'Four practices, four trees',
      summary: 'A valid attempt at Depth Practice, Listening & Recall, Visual Observation & Analysis or Reasoning & Digital Judgment progresses only that practice’s tree in the one fixed Personal Garden.',
      brief: 'Each valid practice grows only its own tree in the Personal Garden.',
      show: ['garden', 'practice', 'practice.2', 'practice.3', 'practice.4'],
      labels: { practice: 'Depth Practice', 'practice.2': 'Listening & Recall', 'practice.3': 'Visual Observation', 'practice.4': 'Digital Judgment' },
      shorts: { practice: 'Depth', 'practice.2': 'Listening', 'practice.3': 'Challenge', 'practice.4': 'Protected' },
      subs: { garden: 'Four trees, one scene' },
      edges: ['practice>garden', 'practice.2>garden', 'practice.3>garden', 'practice.4>garden'], flows: ['practice>garden'], token: 'leaf',
      note: { kind: 'event', title: 'Depth tree progressed', text: 'One valid Depth Practice attempt progressed the Depth tree only. Extra repetitions do not generate limitless growth.' },
      details: {
        what: 'A valid practice attempt produced one tree effect.',
        who: 'The Individual (attempt); reward rules (effect).',
        changed: 'One Practice Attempt; one Depth-tree progress effect under the policy version.',
        visible: 'Garden, Activities history and Insights → Meaningful Practice.',
        rules: ['Exactly four Personal trees, mapped one-to-one to the four practices; no central fifth tree (D07, D08).', 'No recent data is neutral; nothing dims or wilts (D06).', 'Thresholds and species remain open policy values.'],
        where: ['training.html', 'garden.html', 'insights.html']
      },
      spec: ['§7.2', '§9.1', '§9.2', 'D06', 'D07', 'D08'], scenarios: ['A']
    },
    {
      id: 'pers-routine',
      title: 'Offline routine, self-reported',
      summary: 'The Individual ticks off their chosen offline routine, such as a short walk or a book. A qualifying record may unlock a small, bounded flower.',
      show: ['routine', 'flower'],
      subs: { routine: 'Self-reported', flower: 'Personal Garden' },
      edges: ['routine>flower'], flows: ['routine>flower'], token: 'flower',
      note: { kind: 'info', title: 'Honestly labeled', text: 'A checklist tick is self-report, not verified evidence. Arbitrary personal to-dos earn nothing.' },
      details: {
        what: 'A routine day was recorded.',
        who: 'The Individual.',
        changed: 'One self-reported routine record; possibly one bounded flower effect.',
        visible: 'Activities → My Offline Routine, Garden and Insights → Offline & Experiences.',
        rules: ['Eligible routine → bounded flower (D09).', 'Never infinite growth from self-authored tasks (§7.4).'],
        where: ['training.html', 'garden.html']
      },
      spec: ['§7.4', '§9.2', 'D09'], scenarios: ['A']
    },
    {
      id: 'pers-shield',
      title: 'Digital Shield: two capabilities',
      summary: 'Manual Website Protection blocks chosen sites for a countdown. The Shared Website Usage Reminder prompts once a chosen daily limit is reached. Both work only inside a supported browser.',
      show: ['individual', 'shield', 'shield.2'],
      at: { individual: [500, 120] },
      labels: { shield: 'Website Protection', 'shield.2': 'Usage Reminder' },
      shorts: { shield: 'Protection', 'shield.2': 'Reminder' },
      subs: { shield: 'Countdown block', 'shield.2': 'Shared daily limit' },
      edges: ['individual>shield', 'individual>shield.2'], flows: ['individual>shield', 'individual>shield.2'], token: 'shield',
      note: { kind: 'caution', title: 'Browser-scoped', text: 'The Shield cannot block phone apps or detect Reels-only time. The current demo stores preferences locally and does not block anything.' },
      details: {
        what: 'The two Shield capabilities.',
        who: 'The Individual.',
        changed: 'Shield settings; protection sessions; reminder prompts.',
        visible: 'Shield and, when supported, Insights → Digital Usage.',
        rules: ['Exactly two capabilities (§6).', 'The reminder offers Continue Anyway or Back to DeepSprout and does not override an active strict block (§6.2).', 'No claim of bypass-proof or mobile-app enforcement (§6.4).'],
        where: ['shield.html', 'insights.html']
      },
      simulated: 'Blocking and usage measurement require the optional browser extension; the current page is a local preview.',
      spec: ['§6', '§6.4', '§24.5'], scenarios: ['A']
    },
    {
      id: 'pers-insights',
      title: 'Insights keep every source labeled',
      summary: 'Insights shows digital usage, plan adherence, practice, routine and participation records, each labeled with its source and period. Missing data reads “No data”, never zero.',
      show: ['practice', 'shield', 'routine', 'insights'],
      at: { practice: [200, 140], shield: [500, 140], routine: [800, 140], insights: [500, 420] },
      labels: { practice: 'Practice attempts', shield: 'Browser usage', routine: 'Offline routine' },
      shorts: { practice: 'Practice', shield: 'Usage', routine: 'Routine' },
      subs: { practice: 'System-scored', shield: 'Browser-observed', routine: 'Self-reported' },
      edges: ['practice>insights', 'shield>insights', 'routine>insights'], flows: ['practice>insights', 'shield>insights', 'routine>insights'], token: 'chart',
      note: { kind: 'info', title: 'No invented scores', text: 'There is no recovery percentage and no shared 0–100 axis for unrelated measures. Comparisons appear only when valid matched data exists.' },
      details: {
        what: 'Separate sources feed separate Insights domains.',
        who: 'Computed from the Individual’s own records.',
        changed: 'Nothing is recorded; Insights reads sources.',
        visible: 'Only the Individual.',
        rules: ['Four domains: Digital Usage, Plan Adherence, Meaningful Practice, Offline & Experiences (§10.2).', 'Without extension data: “No browser usage data available” (§10.2).', 'Self-reported, browser-observed, system-scored and Supervisor-confirmed evidence are never interchangeable (§1.3).'],
        where: ['insights.html']
      },
      spec: ['§10.1', '§10.2', '§10.3'], scenarios: ['A']
    },
    {
      id: 'pers-explore',
      title: 'Explore and Community',
      summary: 'Explore offers real Initiatives, sessions and Provider experiences, separate from personal Activities. Community is a finite, moderated place to share. Sharing earns no growth.',
      show: ['individual', 'explore', 'community'],
      at: { individual: [500, 120] },
      edges: ['individual>explore', 'individual>community'], flows: ['individual>explore', 'individual>community'], token: 'arrow',
      note: { kind: 'info', title: 'Different purposes', text: 'Opportunities in Explore are optional; a Recovery Cycle never requires buying a trip. Posts, likes and comments never grant Garden growth.' },
      details: {
        what: 'The two social and opportunity destinations.',
        who: 'The Individual.',
        changed: 'Nothing until the person applies, books or posts.',
        visible: 'Explore listings are public to members; Community posts are moderated.',
        rules: ['Explore is not the Activities tab for browsing practices (§7.7).', 'Sharing and likes grant no Garden growth (§7.5, §12.1).', 'Community’s final redesign is deliberately postponed (§12).'],
        where: ['explore.html', 'community.html', 'admin/moderation']
      },
      spec: ['§11', '§12', '§7.5'], scenarios: ['A']
    },
    {
      id: 'pers-privacy', overview: true,
      title: 'Personal records stay private',
      summary: 'Recovery Plan, Shield data and personal routines belong to the Individual. Coaches, Representatives, Supervisors and Providers never see them through Initiative work.',
      brief: 'Recovery and Shield records stay private; partner staff never see them.',
      show: ['individual', 'shield', 'plan', 'coach', 'rep'],
      at: { individual: [500, 270], shield: [200, 120], plan: [200, 420], coach: [800, 120], rep: [800, 420] },
      labels: { rep: 'Representative' },
      edges: ['individual>shield:side', 'individual>plan:side'],
      status: { coach: '!No access', rep: '!No access' },
      dim: ['coach', 'rep'],
      focus: ['individual'],
      note: { kind: 'caution', title: 'Private by default', text: 'Initiative attendance does not change browser measurements or Recovery metrics, and partner roles cannot read them.' },
      details: {
        what: 'The privacy boundary between personal recovery and Institution operations.',
        who: 'Not applicable.',
        changed: 'Nothing.',
        visible: 'Only the Individual sees their private records.',
        rules: ['Private Shield and Recovery data is outside every partner role’s scope (§23.1).', 'Initiative or camp participation never fabricates Shield or Recovery improvement (D46).', 'An unrelated awareness Initiative does not alter a personal recovery score (§1.1).'],
        fails: ['A partner role requesting these records is denied (PRIV-18).'],
        where: ['recovery-plan.html', 'shield.html', 'admin/users']
      },
      spec: ['§1.3', '§23.1', '§24.1', '§25.1 PRIV-18', 'D46'], scenarios: ['A', 'C']
    }
  ]
});
