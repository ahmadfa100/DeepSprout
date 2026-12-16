import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';

const base = new URL(process.argv[2] ?? 'http://127.0.0.1:18080');
assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(base.hostname), 'Use a loopback test host');
const transport = base.protocol === 'https:' ? https : http;
const loginPath = '/src/pages/auth/login/login.html';
const demoPassword = process.env.DEEPSPROUT_DEMO_PASSWORD ?? 'DeepSprout@Demo2026';

function browser() {
    const cookies = new Map();
    return (path, fields) => new Promise((resolve, reject) => {
        const body = fields ? new URLSearchParams(fields).toString() : undefined;
        const headers = { cookie: Array.from(cookies.values()).join('; ') };
        if (body) headers['content-type'] = 'application/x-www-form-urlencoded';
        const request = transport.request(new URL(path, base), {
            method: body ? 'POST' : 'GET', headers, rejectUnauthorized: false
        }, response => {
            for (const header of response.headers['set-cookie'] ?? []) {
                const cookie = header.split(';')[0];
                cookies.set(cookie.split('=')[0], cookie);
            }
            response.setEncoding('utf8');
            let text = '';
            response.on('data', chunk => { text += chunk; });
            response.on('end', () => resolve({ status: response.statusCode, location: response.headers.location, text }));
            response.on('error', reject);
        });
        request.setTimeout(15000, () => request.destroy(new Error(`Timed out: ${path}`)));
        request.on('error', reject);
        request.end(body);
    });
}

async function login(email, password = demoPassword, expected = 302) {
    const request = browser();
    const page = await request(loginPath);
    assert.equal(page.status, 200);
    const token = page.text.match(/name="__RequestVerificationToken"[^>]+value="([^"]+)"/)?.[1];
    assert.ok(token, 'Login form antiforgery token');
    const result = await request(loginPath, { Email: email, Password: password, __RequestVerificationToken: token });
    assert.equal(result.status, expected, `Login for ${email}`);
    if (expected === 302) {
        assert.ok(result.location.startsWith('/'), `Local destination for ${email}`);
        const destination = await request(result.location);
        if (result.location === '/admin.html') {
            assert.equal(destination.location, '/workspaces.html?community=live#/admin/overview');
            assert.equal((await request(destination.location)).status, 200, 'Live admin workspace');
        } else {
            assert.equal(destination.status, 200, `Destination for ${email}`);
        }
        assert.equal((await request('/account/session')).status, 200, `Authenticated session for ${email}`);
    }
    return { request, location: result.location };
}

async function json(request, path) {
    const response = await request(path);
    assert.equal(response.status, 200, path);
    return JSON.parse(response.text);
}

const demoEmail = key => `${key}@deepsprout-demo.test`;
if (process.argv.includes('--production')) {
    assert.equal((await browser()('/__graduation-demo/status')).status, 404);
    await login(demoEmail('institution'), demoPassword, 200);
    console.log('PASS: Production status route is absent and the demo password cannot sign in.');
} else {
    const status = await json(browser(), '/__graduation-demo/status');
    assert.equal(status.environment, 'Development');
    assert.ok(status.build && status.processId > 0);
    assert.ok(['created', 'existing'].includes(status.seedState), status.seedState);
    assert.equal(status.demoAccountCount, 24);
    assert.equal(status.institutionVerified, true);

    const rep = await login(demoEmail('institution'));
    const institution = rep.location.match(/institution=([\w-]+)/)?.[1];
    assert.ok(institution, 'Institution workspace redirect');
    const initiatives = await json(rep.request, `/api/initiatives/owned?institution=${institution}`);
    const active = initiatives.find(row => row.title === 'Focus & Digital Balance (Demo)');
    assert.equal(active?.status, 'Published');
    assert.equal(active.accepted, 20);
    const id = active.id;
    const grouping = await json(rep.request, `/api/initiative-groups/manage/${id}`);
    assert.equal(grouping.groups.length, 2);
    assert.equal(grouping.students.length, 20);
    assert.equal((await json(rep.request, `/api/initiative-reports/Representative/${id}`)).reports.length, 3);
    const gardenPath = `/api/initiative-gardens/${id}/`;
    const garden = await json(rep.request, gardenPath+'Representative');
    assert.equal(garden.contributionCount, 6);
    assert.equal(garden.contributorCount, 6);
    assert.equal(garden.contributingGroupCount, 2);
    assert.equal(garden.history.length, 6);

    const supervisor = (await login(demoEmail('supervisor'))).request;
    assert.deepEqual(await json(supervisor, gardenPath+'Supervisor'), garden);
    const summary = await json(supervisor, `/api/initiative-reports/Supervisor/${id}`);
    assert.equal(summary.groups.length, 2);
    assert.equal(summary.reports.length, 3);
    const attendance = await json(supervisor, `/api/initiative-attendance/Supervisor/${id}`);
    assert.equal(attendance.length, 3);
    assert.ok(attendance.every(session => session.registrations === 20 && !session.needsSupervisor));
    assert.ok(attendance.some(session => session.present === 16 && session.late === 2 && session.absent === 2));

    for (const [key, index] of [['coach01', 0], ['coach02', 1]]) {
        const coach = (await login(demoEmail(key))).request;
        assert.deepEqual(await json(coach, gardenPath+'Coach'), garden);
        const work = await json(coach, `/api/initiative-work/coach/${id}`);
        assert.equal(work.groups.length, 1);
        assert.equal(work.groups[0].name, grouping.groups[index].name);
        assert.equal(work.students.length, 10);
        const published = work.assignments.filter(assignment => assignment.status === 'Published');
        assert.equal(published.length, 3);
        const closed = work.assignments.filter(assignment => assignment.status === 'Closed');
        assert.equal(closed.length, 1);
        assert.equal(closed[0].recipients.length, 3);
        const recipients = published.flatMap(assignment => assignment.recipients);
        assert.equal(recipients.length, 30);
        for (const state of ['Approved', 'Submitted', 'NeedsRevision']) {
            assert.ok(recipients.some(row => row.status === state), state);
        }
        assert.equal((await json(coach, `/api/initiative-reports/Coach/${id}`)).reports.length, 1);
        assert.equal((await coach(`/api/initiative-reports/Supervisor/${id}`)).status, 404);
    }

    for (let i = 1; i <= 20; i++) {
        const key = `student${String(i).padStart(2, '0')}`;
        const student = (await login(demoEmail(key))).request;
        const dashboard = await json(student, '/api/initiative-student');
        assert.equal(dashboard.individualEnabled, true);
        assert.equal(dashboard.selected.initiativeId, id);
        assert.equal(dashboard.group.name, grouping.groups[i <= 10 ? 0 : 1].name);
        assert.equal(dashboard.group.memberCount, 10);
        const history = dashboard.memberships.find(row => row.title === 'Digital Habits Foundations (Demo)');
        assert.equal(history?.status, i <= 6 ? 'Completed' : undefined);
        const tasks = await json(student, `/api/initiative-work/mine?initiative=${id}`);
        assert.equal(tasks.filter(task => task.assignmentStatus === 'Published').length, 3);
        if (i === 1 || i === 11) {
            assert.ok(tasks.some(task => task.assignmentStatus === 'Closed' && task.attempts.length > 0));
            assert.deepEqual(await json(student, gardenPath+'Student'), garden);
        }
        assert.equal((await json(student, '/api/initiative-sessions/mine')).length, 3);
        await json(student, '/api/recovery-plan');
        await json(student, '/api/personal-garden');
    }

    if (process.argv.includes('--synthetic-admin')) {
        const admin = await login('ahmad100.fa100@gmail.com', 'AdminSmokePass@2026');
        assert.equal(admin.location, '/admin.html');
        const directory = await json(admin.request, '/api/admin/institutions?q=Horizon%20Youth%20Center');
        assert.ok(directory.items.some(row => row.id === institution && row.status === 'Verified'));
    }
    console.log('PASS: 24 MVC logins and authenticated role, group, task, attendance, history, garden and report reads.');
}
