/**
 * Runs one check-in task end to end.
 *
 * The player uses private SQL attempts in the Individual workspace and a separate demo mode.
 * Questionnaire drafts persist. Interrupted continuous tasks require a new run.
 */
(() => {
  if (window.DeepSproutPersonal?.denied()) { try { window.DeepSproutPersonal.requireAccess(); } catch {} return; }
  const Account = window.DeepSproutAccount;
  const Lab = window.DeepSproutLab;
  let account = null, run = null, runActive = false, interrupted = false, pendingResult = null;
  let live = false, demo = false, catalog, entry, liveDraft, requestId, finishing = false, leaving = false;
  let writes = Promise.resolve();
  const feedback=document.getElementById('assessment-state');
  const failure=error=>{feedback.hidden=false;feedback.textContent=error.message;};
  let mode = { mode: 'practice', kind: 'practice' };
  const INSTRUMENTS = window.DeepSproutAssessments;
  const params = new URLSearchParams(location.search);
  const id = params.get('test');
  const onboardingFlow = params.get('flow') === 'onboarding';
  const attemptKind = params.get('mode') === 'practice' ? 'Practice' : 'Baseline';
  const instrument = INSTRUMENTS[id];

  if (!instrument) { location.replace('lab.html'); return; }

  const stages = [...document.querySelectorAll('.as-stage')];
  const barMeter = document.getElementById('bar-meter');
  const barStep = document.getElementById('bar-step');

  const showStage = (name, { step = '', progress = 0 } = {}) => {
    stages.forEach(stage => { stage.hidden = stage.dataset.stage !== name; });
    barStep.textContent = step;
    barMeter.style.width = `${Math.round(progress * 100)}%`;
    window.scrollTo({ top: 0, behavior: 'auto' });
  };

  document.getElementById('bar-title').textContent = instrument.title;

  /* ------------------------------------------------------------ intro stage */

  document.getElementById('intro-kind').textContent = instrument.kind;
  document.getElementById('intro-title').textContent = instrument.intro.heading;
  document.getElementById('intro-body').textContent = instrument.intro.body;
  document.getElementById('intro-icon').className = `badge-icon as-intro-mark ${instrument.tone}`;
  document.getElementById('intro-icon').innerHTML = `<svg><use href="#${instrument.icon}"/></svg>`;
  document.getElementById('intro-points').replaceChildren(...instrument.intro.points.map(point => {
    const item = document.createElement('li');
    item.textContent = point;
    return item;
  }));
  document.getElementById('intro-records').textContent = instrument.records;
  document.getElementById('intro-caveat').textContent = instrument.evidence === 'verified'
    ? 'A task result reflects one attempt on one day. Tiredness, interruptions and practice all move it.'
    : 'These answers are stored as self-reports. They are never combined with the timed task results.';

  const begin = document.getElementById('begin-button');
  const banner = document.getElementById('mode-banner');
  begin.disabled = true;
  document.getElementById('begin-button').addEventListener('click', start);
  showStage('intro', { step: instrument.kind });

  async function loadLivePlayer() {
    live = true;
    const savedId = params.get('attempt');
    if (savedId) {
      if (!/^[\da-f-]{36}$/i.test(savedId)) throw new Error('Choose a saved result from Lab history.');
      const saved = await Lab.request('/attempts/' + savedId);
      if (saved.assessment !== id || !['Valid','Invalid'].includes(saved.status))
        throw new Error('Choose a saved result from Lab history.');
      showSavedResult(saved);
      return;
    }

    demo = params.get('mode') === 'demo';
    if (demo) {
      banner.hidden = false;
      banner.textContent = 'Demo preview · nothing is saved to your account';
      begin.disabled = false;
      return;
    }
    catalog = await Lab.request();
    entry = catalog.assessments.find(item => item.assessment === id);
    liveDraft = attemptKind === 'Practice' ? entry.practiceDraft : entry.baselineDraft;
    banner.hidden = false;
    banner.textContent = attemptKind === 'Practice' ? 'Practice round · saved separately in Lab history' : 'Optional baseline';
    if (liveDraft?.canResume) {
      banner.textContent = 'Your saved answers are ready to resume.';
      begin.textContent = 'Resume questionnaire';
    } else if (liveDraft) {
      banner.textContent = id === 'digital-habits'
        ? 'This unfinished attempt uses an unavailable version. Discard it to start again when a version is available.'
        : 'An unfinished continuous task needs a new attempt. Its partial responses stay in history.';
      begin.textContent = entry.instrument ? 'Restart assessment' : 'Close unfinished attempt';
    } else if (!entry.instrument || (attemptKind === 'Baseline' && !entry.baselineAvailable)) {
      banner.textContent = !entry.instrument
        ? 'A supported published version is unavailable. You can try the labeled demo preview from Lab.'
        : 'Your baseline is already recorded. Practice rounds are available from Lab.';
      return;
    }
    if (id !== 'digital-habits')
      document.getElementById('intro-caveat').textContent = id === 'depth-challenge'
        ? 'Comprehension is scored from your answers. Reading time comes from this browser.'
        : 'Responses and reaction times come from this browser. The server checks their format and scores the reported responses.';
    begin.disabled = false;
  }

  (Lab.isLive() ? loadLivePlayer() : Account.load().then(loaded => {
    if (Lab.isLive(loaded)) return loadLivePlayer();
    account = loaded;
    const allowed = account.checkInMode(id);
    // ?mode=practice always runs a practice round, even when an official attempt is open.
    mode = params.get('mode') === 'practice' ? { ...allowed, mode: 'practice', kind: 'practice' } : allowed;
    const names = Account.NAMES;
    if (mode.mode === 'practice') {
      banner.hidden = false;
      banner.textContent = 'Practice round — this does not count towards your results';
      begin.innerHTML = 'Start practice round <svg><use href="#i-arrow"/></svg>';
      if (allowed.mode === 'practice' && allowed.opens) {
        document.getElementById('intro-caveat').textContent = `Your next official ${names.checkIn.toLowerCase()} opens ${Account.format.date(allowed.opens, { weekday: true, year: true })}. Practice as often as you like until then — it is never recorded.`;
      }
    } else if (mode.kind === 'recheck') {
      banner.hidden = false;
      banner.dataset.kind = 'official';
      banner.textContent = mode.late
        ? `Official ${names.checkIn.toLowerCase()} — taken after the window closed, so the result will be marked late`
        : `Free official weekly ${names.checkIn.toLowerCase()} — comparisons require compatible valid protocols`;
    }
    let draft=mode.mode==='practice'?null:account.assessmentDraft(id);
    if(draft&&(draft.mode!==mode.mode||draft.windowId!==(allowed.windowId||'baseline'))){account.interruptAssessment(draft.id,'The original official window closed or changed.');draft=null;banner.hidden=false;banner.textContent='The old window is closed. Its incomplete answers do not complete a later official window.';}
    if(draft&&id!=='digital-habits'){
      account.interruptAssessment(draft.id,'Page reloaded before the timed measurement completed.');interrupted=true;
      banner.hidden=false;banner.textContent='Interrupted timed assessment — restart with a new attempt. No partial score counts.';begin.textContent='Restart assessment';
    }else if(!draft&&id!=='digital-habits'&&account.exportRecord().assessmentRuns.filter(r=>r.definitionId===id).at(-1)?.status==='Interrupted'&&allowed.mode==='official'){interrupted=true;banner.hidden=false;banner.textContent='Interrupted timed assessment — restart with a new attempt. No partial score counts.';begin.textContent='Restart assessment';}
    else if(draft){banner.hidden=false;banner.textContent='Saved questionnaire answers are ready to resume.';begin.textContent='Resume questionnaire';}
    if(allowed.mode!=='official'&&(onboardingFlow||params.get('mode')!=='practice')){
      begin.hidden=true;banner.hidden=false;banner.textContent='A first official result is already recorded for this task. Your history remains in Lab; another official reassessment is not scheduled.';
      const link=document.createElement('a');link.className='btn btn-primary';link.href='lab.html';link.textContent='Back to Lab';begin.after(link);
    }
    banner.hidden = false;
    banner.textContent = 'Browser demo · ' + (banner.textContent || 'optional baseline');
    begin.disabled = false;
  })).catch(error => {
    banner.hidden = false;
    banner.textContent = 'Your account could not be loaded. Reload to retry; no result has been recorded.';
    failure(error);begin.disabled = true;
  });

  /* --------------------------------------------------------------- quitting */

  const quitDialog = document.getElementById('quit-dialog');
  document.getElementById('quit-button').addEventListener('click', () => {
    if (live && !demo) {
      document.getElementById('abandon-assessment').hidden = !runActive || id !== 'digital-habits';
      document.querySelector('#quit-dialog .ds-dialog-inner p:not(.eyebrow)').textContent = id === 'digital-habits'
        ? 'Leave to pause with your saved answers, or discard the unfinished attempt.'
        : 'Leaving interrupts this continuous task. You can try again with a new attempt.';
      if (runActive && id !== 'digital-habits') interruptMeasurement('The timed assessment was stopped.');
      quitDialog.showModal();
      return;
    }
    if(id!=='digital-habits'&&runActive)interruptMeasurement('The timed assessment was stopped.');
    document.querySelector('#quit-dialog .ds-dialog-inner p:not(.eyebrow)').textContent=id==='digital-habits'?'Your saved answers will resume. An unfinished questionnaire is not an official result.':'Timed measurements cannot continue safely after interruption. Restart creates a separate attempt; no scores are combined.';
    quitDialog.querySelector('.btn[data-close-dialog]').textContent=id==='digital-habits'?'Keep going':'Restart assessment';
    quitDialog.showModal();
  });
  quitDialog.querySelectorAll('[data-close-dialog]').forEach(button =>
    button.addEventListener('click', () => { quitDialog.close(); if(interrupted&&button.classList.contains('btn'))start(); }));
  async function pauseQuestionnaire(event) {
    if (!live || demo || !runActive || id !== 'digital-habits') return;
    event.preventDefault();
    if (leaving) return;
    leaving = true;
    try {
      await change('save', { answers: instrument.items.map(item => surveyAnswers[item.id] ?? null) });
      await change('pause');
      runActive = false;
      location.href = 'lab.html';
    }
    catch (error) { quitDialog.close(); failure(error); }
    finally { leaving = false; }
  }
  document.getElementById('leave-assessment').addEventListener('click', pauseQuestionnaire);
  document.querySelector('.as-exit').addEventListener('click', pauseQuestionnaire);
  document.getElementById('abandon-assessment').addEventListener('click', async () => {
    if (!runActive) return;
    try { await change('abandon'); runActive = false; location.href = 'lab.html'; }
    catch (error) { quitDialog.close(); failure(error); }
  });

  /* ------------------------------------------------------------------ start */

  function change(action, responses, keepalive = false) {
    const write = writes.then(async () => {
      run = await Lab.request(`/attempts/${run.attempt.id}/${action}`, {
        rowVersion: run.rowVersion, responses
      }, catalog.requestToken, keepalive);
      return run;
    });
    writes = write.catch(() => {});
    return write;
  }

  async function start() {
    if (begin.disabled || finishing) return;
    begin.disabled = true;
    try {
      if (live && !demo) {
        await writes;
        if (liveDraft && !liveDraft.canResume) {
          await Lab.request(`/attempts/${liveDraft.id}/${id === 'digital-habits' ? 'abandon' : 'interrupt'}`,
            { rowVersion: liveDraft.rowVersion }, catalog.requestToken);
          liveDraft = null;
        }
        const version = liveDraft?.instrumentVersionId || entry.instrument?.id;
        if (!version) { location.href = 'lab.html'; return; }
        requestId ||= crypto.randomUUID();
        run = await Lab.request('/attempts', { assessment: id, kind: attemptKind, instrumentVersionId: version, requestId,
          presentation: window.innerWidth < 640 ? 'narrow' : 'wide' }, catalog.requestToken);
        requestId = null;
      } else if (!demo) {
        if (!account) throw new Error('Reload your account before starting.');
        run = account.beginAssessment(id,{practice:mode.mode==='practice',context:{presentation:window.innerWidth<640?'narrow':'wide'}});
      }
      runActive=true;interrupted=false;pendingResult=null;feedback.hidden=true;
    } catch (error) { failure(error); return; }
    finally { begin.disabled = false; }
    if (document.hidden && live && !demo && id !== 'digital-habits') {
      interruptMeasurement('The page was hidden before the continuous task could begin.');
      return;
    }
    clearTimers();trial=0;taskPaused=false;awaitingResponse=false;Object.assign(taskRecord,{hits:[],omissions:0,falseAlarms:0,commissions:0,noGoTotal:0,goTotal:0,inputMethods:[]});quizIndex=0;quizAnswers.length=0;
    trialResponses = []; trialLatency = null; trialEarly = 0; trialInput = null;
    if (id === 'digital-habits') startSurvey();
    else if (id === 'depth-challenge') startPassage();
    else startTask();
  }

  /* ------------------------------------------- instrument 1: questionnaire */

  const surveyAnswers = {};

  function startSurvey() {
    Object.keys(surveyAnswers).forEach(k=>delete surveyAnswers[k]);Object.assign(surveyAnswers,run?.answers||{});
    run?.progress?.answers?.forEach((value,index) => { if (value != null) surveyAnswers[instrument.items[index].id] = value; });
    const form = document.getElementById('survey-form');
    form.replaceChildren(...instrument.items.map((item, position) => {
      const wrapper = document.createElement('fieldset');
      wrapper.className = 'as-item';
      wrapper.style.border = '1px solid var(--line)';
      wrapper.style.margin = '0';

      const legend = document.createElement('legend');
      legend.className = 'as-item-text';
      legend.textContent = `${position + 1}. ${item.text}`;

      const scale = document.createElement('div');
      scale.className = 'as-scale';
      scale.setAttribute('role', 'radiogroup');
      scale.setAttribute('aria-label', item.text);

      instrument.scale.forEach((label, value) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.setAttribute('role', 'radio');
        button.setAttribute('aria-checked', String(surveyAnswers[item.id]===value));
        button.textContent = label;
        button.addEventListener('click', () => {
          if (leaving || finishing || pendingResult) return;
          const answers={...surveyAnswers,[item.id]:value};
          try{if(!live&&mode.mode==='official')account.saveAssessmentProgress(run.id,answers);}catch(error){failure(error);return;}
          surveyAnswers[item.id] = value;feedback.hidden=true;
          [...scale.children].forEach((sibling, siblingValue) =>
            sibling.setAttribute('aria-checked', String(siblingValue === value)));
          updateSurveyProgress();
          if (live && !demo) change('save', { answers: instrument.items.map(item => answers[item.id] ?? null) }).catch(failure);
        });
        scale.append(button);
      });

      wrapper.append(legend, scale);
      return wrapper;
    }));

    updateSurveyProgress();
    showStage('survey', { step: `${Object.keys(surveyAnswers).length} of ${instrument.items.length} answered`, progress: Object.keys(surveyAnswers).length/instrument.items.length });
  }

  function updateSurveyProgress() {
    const done = Object.keys(surveyAnswers).length;
    const total = instrument.items.length;
    document.getElementById('survey-progress').textContent = `${done} of ${total} answered`;
    document.getElementById('survey-submit').disabled = done < total;
    barStep.textContent = `${done} of ${total} answered`;
    barMeter.style.width = `${(done / total) * 100}%`;
  }

  document.getElementById('survey-submit').addEventListener('click', () => {
    const values = instrument.items.map(item => surveyAnswers[item.id]);
    if (live && !demo) { submitSaved({ answers: values }); return; }
    const score = values.reduce((sum, value) => sum + value, 0);
    const frequent = values.filter(value => value >= 3).length;
    const strongest = instrument.items[values.indexOf(Math.max(...values))];

    finish({
      summary: [
        { label: 'Items answered', value: `${values.length} of ${instrument.items.length}` },
        { label: 'Rated "often" or more', value: `${frequent} of ${values.length}` },
        { label: 'Strongest self-report', value: strongest.text.replace(/^I /, '').replace(/\.$/, '') }
      ],
      score,
      raw: { answers: { ...surveyAnswers }, scale: instrument.scale },
      lead: 'Your answers are recorded as self-reports. They describe how you see your own week — they are not a score and not a measurement.',
      caveat: 'Self-reports are useful for choosing what to work on. They are kept separate from the three timed tasks and are never averaged with them.'
    });
  });

  /* ------------------------------------- instruments 2 & 3: the timed tasks */

  let taskTimers = [];
  let taskPaused = false;
  let awaitingResponse = false;
  let stimulusKind = null;
  let stimulusShownAt = 0;
  let trial = 0;
  let trialResponses = [], trialLatency = null, trialEarly = 0, trialInput = null;
  const taskRecord = { hits: [], omissions: 0, falseAlarms: 0, commissions: 0, noGoTotal: 0, goTotal: 0, inputMethods: [] };

  const arena = document.getElementById('arena');
  const arenaShape = document.getElementById('arena-shape');
  const arenaLabel = document.getElementById('arena-label');
  const taskFeedback = document.getElementById('task-feedback');
  const taskProgress = document.getElementById('task-progress');

  const later = (fn, delay) => { taskTimers.push(window.setTimeout(fn, delay)); };
  const clearTimers = () => { taskTimers.forEach(window.clearTimeout); taskTimers = []; };
  function interruptMeasurement(reason,render=true){
    if(!runActive||id==='digital-habits')return;
    clearTimers();taskPaused=true;awaitingResponse=false;document.removeEventListener('keydown',onKey);runActive=false;interrupted=true;
    if (live && !demo) {
      begin.disabled = true;
      change('interrupt', undefined, true).then(() => { liveDraft = null; }).catch(error => {
        liveDraft = { id: run.attempt.id, rowVersion: run.rowVersion };
        failure(error);
      }).finally(() => { begin.disabled = false; });
    } else {
      try{if(mode.mode==='official')account.interruptAssessment(run.id,reason);}catch(error){failure(error);}
    }
    if(render){showStage('intro',{step:'Interrupted — restart required'});banner.hidden=false;banner.textContent=reason+' Start a new attempt; separate timed runs are never combined.';begin.textContent='Restart assessment';}
  }
  document.addEventListener('visibilitychange',()=>{if(document.hidden)interruptMeasurement('The page was hidden during a timed measurement.');});
  window.addEventListener('pagehide',()=>interruptMeasurement('Page closed before the timed measurement completed.',false));

  function startTask() {
    document.getElementById('task-title').textContent = instrument.title;
    document.getElementById('task-instruction').textContent = id === 'sustained-attention'
      ? 'Respond the moment the green circle appears. Nothing else needs an action.'
      : 'Respond to the green circle. Do nothing when the amber square appears.';
    showStage('task', { step: 'Get ready', progress: 0 });
    arenaLabel.hidden = false;
    arenaLabel.textContent = 'Starting in 3…';
    let count = 3;
    const tick = () => {
      count -= 1;
      if (count > 0) { arenaLabel.textContent = `Starting in ${count}…`; later(tick, 900); }
      else { arenaLabel.textContent = 'Watch the box'; later(nextTrial, 900); }
    };
    later(tick, 900);
    document.addEventListener('keydown', onKey);
  }

  function nextTrial() {
    if (taskPaused) return;
    if (live && !demo && trial > 0) {
      trialResponses.push({ responded: trialLatency !== null, latencyMs: trialLatency, earlyResponses: trialEarly, inputMethod: trialInput });
      if (trial < instrument.trials) change('save', { trials: [...trialResponses] }).catch(failure);
      trialLatency = null;
      trialEarly = 0;
      trialInput = null;
    }
    if (trial >= instrument.trials) { endTask(); return; }
    trial += 1;
    taskProgress.textContent = `Signal ${trial} of ${instrument.trials}`;
    barMeter.style.width = `${(trial / instrument.trials) * 100}%`;
    barStep.textContent = `Signal ${trial} of ${instrument.trials}`;

    const gap = id === 'sustained-attention'
      ? instrument.minGap + Math.random() * (instrument.maxGap - instrument.minGap)
      : instrument.gapMs + Math.random() * 350;

    arenaShape.hidden = true;
    arena.classList.remove('is-hit', 'is-error');
    arena.classList.add('is-armed');
    arenaLabel.hidden = false;
    arenaLabel.textContent = '';
    awaitingResponse = false;
    stimulusKind = null;

    later(showStimulus, gap);
  }

  function showStimulus() {
    if (taskPaused) return;
    // In go/no-go the first two trials are always "go", so the no-go signals
    // land against an established habit of responding.
    const isNoGo = live && !demo ? run.progress.signals[trial - 1] === 'nogo' :
      id === 'inhibitory-control' && trial > 2 && Math.random() < instrument.noGoRatio;

    stimulusKind = isNoGo ? 'nogo' : 'go';
    if (isNoGo) taskRecord.noGoTotal += 1; else taskRecord.goTotal += 1;

    arenaShape.className = `as-arena-shape ${stimulusKind}`;
    arenaShape.hidden = false;
    arenaLabel.hidden = true;
    awaitingResponse = true;
    stimulusShownAt = performance.now();

    later(() => {
      if (!awaitingResponse) return;
      awaitingResponse = false;
      arenaShape.hidden = true;
      if (stimulusKind === 'go') {
        taskRecord.omissions += 1;
        flash('Missed', false);
      } else {
        flash('Held back', true);
      }
      nextTrial();
    }, instrument.stimulusMs);
  }

  function respond(method='pointer') {
    if (taskPaused || document.querySelector('[data-stage="task"]').hidden) return;
    taskRecord.inputMethods.push(method);
    if (!awaitingResponse) {
      // A press with nothing on screen: an early response, not a hit.
      if (trial > 0 && trial <= instrument.trials) {
        taskRecord.falseAlarms += 1;
        trialEarly += 1;
        flash('Too early', false);
      }
      return;
    }
    const latency = Math.round(performance.now() - stimulusShownAt);
    if (live && !demo && latency > instrument.stimulusMs) return;
    awaitingResponse = false;
    trialLatency = latency;
    trialInput = method;
    clearTimers();
    arenaShape.hidden = true;

    if (stimulusKind === 'go') {
      taskRecord.hits.push(latency);
      arena.classList.add('is-hit');
      flash(`${latency} ms`, true);
    } else {
      taskRecord.commissions += 1;
      arena.classList.add('is-error');
      flash('That one was amber', false);
    }
    later(nextTrial, 420);
  }

  function flash(message, good) {
    taskFeedback.textContent = message;
    taskFeedback.className = good ? 'is-good' : 'is-bad';
    later(() => { taskFeedback.textContent = ''; }, 700);
  }

  function onKey(event) {
    if (event.code !== 'Space') return;
    if (document.querySelector('[data-stage="task"]').hidden) return;
    event.preventDefault();
    respond('keyboard');
  }
  arena.addEventListener('click',()=>respond('pointer'));

  function endTask() {
    clearTimers();
    document.removeEventListener('keydown', onKey);
    arenaShape.hidden = true;
    arena.classList.remove('is-armed', 'is-hit', 'is-error');

    if (live && !demo) { submitSaved({ trials: [...trialResponses] }); return; }
    const times = taskRecord.hits;
    const mean = times.length ? Math.round(times.reduce((sum, value) => sum + value, 0) / times.length) : null;
    const spread = times.length > 1
      ? Math.round(Math.sqrt(times.reduce((sum, value) => sum + (value - mean) ** 2, 0) / times.length))
      : null;

    // An attempt with excessive early responses is recorded but flagged, rather
    // than silently treated as a clean measurement.
    const sloppy = taskRecord.falseAlarms > Math.max(3, instrument.trials * 0.2);

    if (id === 'sustained-attention') {
      finish({
        summary: [
          { label: 'Targets detected', value: `${times.length} of ${taskRecord.goTotal}` },
          { label: 'Missed targets', value: String(taskRecord.omissions) },
          { label: 'Early responses', value: String(taskRecord.falseAlarms) },
          { label: 'Average reaction time', value: mean === null ? 'Not available' : `${mean} ms` },
          { label: 'Steadiness (spread)', value: spread === null ? 'Not available' : `±${spread} ms` }
        ],
        score: taskRecord.goTotal ? Math.round((times.length / taskRecord.goTotal) * 100) : 0,
        raw: { ...taskRecord, meanRt: mean, sdRt: spread },
        valid: !sloppy,
        lead: 'Your responses to the targets were recorded. Reaction time and steadiness are reported separately — a fast average with a wide spread is a different picture from a slower, even one.',
        caveat: sloppy
          ? 'This attempt had a high number of early responses, so the reaction times are flagged as less reliable. A later attempt will give a cleaner reading.'
          : 'One attempt on one day. Tiredness and interruptions move these numbers, and repeating the task tends to improve them on its own.'
      });
      return;
    }

    finish({
      summary: [
        { label: 'Correct responses', value: `${times.length} of ${taskRecord.goTotal}` },
        { label: 'Missed go signals', value: String(taskRecord.omissions) },
        { label: 'Responded on a hold signal', value: `${taskRecord.commissions} of ${taskRecord.noGoTotal}` },
        { label: 'Average reaction time', value: mean === null ? 'Not available' : `${mean} ms` }
      ],
      score: taskRecord.noGoTotal ? Math.round(((taskRecord.noGoTotal - taskRecord.commissions) / taskRecord.noGoTotal) * 100) : 0,
      raw: { ...taskRecord, meanRt: mean, sdRt: spread },
      valid: !sloppy,
      lead: 'Responding quickly and holding back are recorded as two different things. Fast responses with several hold-signal errors is a familiar pattern, not a failure.',
      caveat: sloppy
        ? 'This attempt had a high number of early responses, so it is flagged as less reliable.'
        : 'Response-control tasks are sensitive to practice. A second attempt usually looks better for that reason alone.'
    });
  }

  /* ------------------------------------------ instrument 4: depth challenge */

  let readingStartedAt = 0;
  let quizIndex = 0;
  const quizAnswers = [];

  function startPassage() {
    document.getElementById('passage-tier').textContent = `${instrument.difficulty} · passage ${instrument.version}`;
    document.getElementById('passage-title').textContent = instrument.passageTitle;
    document.getElementById('passage-body').replaceChildren(...instrument.passage.map(text => {
      const paragraph = document.createElement('p');
      paragraph.textContent = text;
      return paragraph;
    }));
    readingStartedAt = performance.now();
    showStage('passage', { step: 'Reading', progress: .2 });
  }

  document.getElementById('passage-done').addEventListener('click', () => {
    readingStartedAt = performance.now() - readingStartedAt;
    if (live && !demo) change('save', quizProgress()).catch(failure);
    renderQuizQuestion();
  });

  function renderQuizQuestion() {
    const question = instrument.questions[quizIndex];
    document.getElementById('quiz-count').textContent = `Question ${quizIndex + 1} of ${instrument.questions.length}`;
    document.getElementById('quiz-title').textContent = question.text;

    const options = document.getElementById('quiz-options');
    options.replaceChildren(...question.options.map((label, position) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'choice';
      button.setAttribute('role', 'radio');
      button.setAttribute('aria-checked', String(quizAnswers[quizIndex] === position));
      button.innerHTML = `<span class="mark"><svg><use href="#i-check"/></svg></span><span><strong>${label}</strong></span>`;
      button.addEventListener('click', () => {
        if (finishing || pendingResult) return;
        quizAnswers[quizIndex] = position;
        [...options.children].forEach((sibling, siblingIndex) =>
          sibling.setAttribute('aria-checked', String(siblingIndex === position)));
        document.getElementById('quiz-next').disabled = false;
      });
      return button;
    }));

    document.getElementById('quiz-next').disabled = quizAnswers[quizIndex] === undefined;
    document.getElementById('quiz-next').innerHTML = quizIndex === instrument.questions.length - 1
      ? 'Finish <svg><use href="#i-arrow"/></svg>'
      : 'Next <svg><use href="#i-arrow"/></svg>';

    showStage('quiz', {
      step: `Question ${quizIndex + 1} of ${instrument.questions.length}`,
      progress: .2 + .8 * (quizIndex / instrument.questions.length)
    });
  }

  document.getElementById('quiz-next').addEventListener('click', () => {
    if (quizIndex < instrument.questions.length - 1) {
      if (live && !demo) change('save', quizProgress()).catch(failure);
      quizIndex += 1;
      renderQuizQuestion();
      return;
    }
    if (live && !demo) { submitSaved(quizProgress()); return; }
    const correct = instrument.questions.reduce(
      (total, question, position) => total + (quizAnswers[position] === question.answer ? 1 : 0), 0);
    const seconds = Math.round(readingStartedAt / 1000);
    const words = instrument.passage.join(' ').split(/\s+/).length;

    finish({
      summary: [
        { label: 'Questions correct', value: `${correct} of ${instrument.questions.length}` },
        { label: 'Reading time', value: `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, '0')}s` },
        { label: 'Passage', value: `${instrument.difficulty} · ${words} words` }
      ],
      score: correct,
      raw: { correct, total: instrument.questions.length, readingSeconds: seconds, answers: [...quizAnswers] },
      lead: 'Accuracy and reading time are recorded together. Reading quickly and answering poorly is a different result from reading slowly and answering well.',
      caveat: 'Comparisons only hold between passages of the same difficulty tier. A different passage is a different task.'
    });
  });

  /* ----------------------------------------------------------------- finish */

  function quizProgress() {
    return {
      answers: instrument.questions.map((_, index) => quizAnswers[index] ?? null),
      readingSeconds: Math.round(readingStartedAt / 1000)
    };
  }

  async function submitSaved(responses) {
    if (finishing) return;
    finishing = true;
    runActive = false;
    pendingResult = responses;
    const retry = document.getElementById('retry-save');
    retry.hidden = true;
    try {
      const saved = await change('submit', responses);
      pendingResult = null;
      feedback.hidden = true;
      showSavedResult(saved.attempt);
    } catch (error) {
      failure(error);
      retry.hidden = false;
    } finally { finishing = false; }
  }

  function showSavedResult(result) {
    const state = Lab.status(result);
    document.getElementById('result-title').textContent = result.status === 'Valid' ? `${instrument.title} recorded` : state;
    document.getElementById('result-lead').textContent = `${Lab.kind(result)} · ${Lab.evidence(result)}`;
    document.getElementById('result-caveat').textContent = result.score?.evidence === 'BrowserObserved'
      ? 'Timing and input are reported by your browser. The server scores those observations.'
      : 'This result describes one attempt and stays separate from your Recovery Plan.';
    const rows = document.getElementById('result-rows');
    rows.replaceChildren();
    for (const {label, value} of [...Lab.summary(result), {label:'Instrument version', value:Lab.version(result)}]) {
      const dt = document.createElement('dt'), dd = document.createElement('dd');
      dt.textContent = label;
      dd.textContent = value;
      rows.append(dt,dd);
    }
    const actions = document.getElementById('result-actions');
    actions.innerHTML = '<a class="btn btn-primary" href="../insights/insights.html#checkins">See your results</a><a class="btn btn-ghost" href="lab.html">Back to Lab</a>';
    showStage('result', { step: result.status === 'Valid' ? 'Recorded' : state, progress: 1 });
  }

  function finish({ summary, raw, lead, caveat, valid = true, score }) {
    clearTimers();document.removeEventListener('keydown',onKey);
    const official = mode.mode === 'official' && account;
    const names = Account.NAMES;
    if (official) {
      try{const saved=account.mutate({
        type: 'assessment.add',
        attempt: {
          id: run.id,
          definitionId: id,
          official: true,
          cycle: mode.cycle,
          on: account.todayKey,
          late: Boolean(mode.late),
          valid,
          score,
          version: instrument.version,startedAt:run.startedAt,
          details: summary,
          raw
        }
      });valid=saved.attempt.valid;if(!valid)caveat=saved.attempt.validity.reason;}catch(error){pendingResult={summary,raw,lead,caveat,valid,score};failure(error);document.getElementById('retry-save').hidden=false;return;}
    }
    runActive=false;pendingResult=null;feedback.hidden=true;document.getElementById('retry-save').hidden=true;

    document.getElementById('result-title').textContent = official
      ? valid?`${instrument.title} recorded${mode.late ? ' · marked late' : ''}.`:'Invalid attempt recorded — retry required.'
      : demo ? 'Demo preview finished' : 'Practice round finished — not recorded.';
    document.getElementById('result-lead').textContent = official
      ? lead
      : 'This run did not count towards your results. It is not stored, and it is never compared with anything.';
    document.getElementById('result-caveat').textContent = caveat;

    const rows = document.getElementById('result-rows');
    rows.replaceChildren();
    summary.forEach(entry => {
      const dt = document.createElement('dt');
      dt.textContent = entry.label;
      const dd = document.createElement('dd');
      dd.textContent = entry.value;
      rows.append(dt, dd);
    });
    const dt = document.createElement('dt');
    dt.textContent = 'Instrument version';
    const dd = document.createElement('dd');
    dd.textContent = instrument.version;
    rows.append(dt, dd);

    const actions = document.getElementById('result-actions');
    actions.replaceChildren();
    if(official&&!valid){const retry=document.createElement('a');retry.className='btn btn-primary';retry.href=`assessment.html?test=${id}${onboardingFlow?'&flow=onboarding':''}`;retry.textContent='Retry this official assessment';actions.append(retry);}
    else {
      const results = document.createElement('a');
      results.className = 'btn btn-primary';
      results.href = '../insights/insights.html#checkins';
      results.innerHTML = `See your results <svg><use href="#i-arrow"/></svg>`;
      actions.append(results);
      const back = document.createElement('a');
      back.className = 'btn btn-ghost';
      back.href = 'lab.html';
      back.textContent = `Back to ${names.checkInPage}`;
      actions.append(back);
    }

    showStage('result', { step: official ? valid?'Recorded':'Invalid attempt · retry required' : 'Practice round · not recorded', progress: 1 });
  }
  document.getElementById('retry-save').addEventListener('click',()=>{
    if(pendingResult) live && !demo ? submitSaved(pendingResult) : finish(pendingResult);
  });
})();
