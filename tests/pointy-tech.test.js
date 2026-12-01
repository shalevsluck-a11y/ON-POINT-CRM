// Regression: "add job ... Zohar as technician" added the job on the owner. Pointy now
// resolves the named tech. Tests the real matcher from js/app.js.
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const src = fs.readFileSync(path.join(__dirname, '..', 'js', 'app.js'), 'utf8');
const m = src.match(/function _pointyFindTech\(name, techs\)\{[\s\S]*?\n  \}\n/);
assert.ok(m, '_pointyFindTech not found in js/app.js');
const find = new Function(m[0] + '\nreturn _pointyFindTech;')();

const techs = [{ id: 'a', name: 'SHALEV', isOwner: true }, { id: 'b', name: 'ZOHAR BH' }, { id: 'c', name: 'Zo' }];
assert.strictEqual(find('Zohar', techs).id, 'b');     // the operator's case
assert.strictEqual(find(' zohar bh ', techs).id, 'b');
assert.strictEqual(find('zo', techs).id, 'c');        // exact name beats "contains"
assert.strictEqual(find('shalev', techs).id, 'a');
assert.strictEqual(find('Mike', techs), null);
assert.strictEqual(find('', techs), null);            // empty must not match the first tech
assert.strictEqual(find('Zohar', undefined), null);

const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
assert.ok(/name: 'add_job'[\s\S]{0,900}techName/.test(server), 'add_job has no techName');
assert.ok(server.includes("is already a technician"), 'add_tech can still duplicate an existing technician');
assert.ok(src.includes("'[added job for '"), 'Pointy is not told which job was just added');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
assert.ok(!/id="pointy-input"[^>]*!event\.shiftKey/.test(html), 'plain Enter still sends in Pointy');

// "it's Google Ditmas": Pointy can fill "Found us on", per Google listing.
const Pipeline = require('../js/pipeline.js');
assert.ok(Pipeline.CHANNELS.includes('Google Ditmas Ave') && Pipeline.CHANNELS.includes('Google'), 'no per-listing Google choice');
assert.strictEqual((server.match(/leadChannel:\{type:'string',enum:Pipeline\.CHANNELS/g) || []).length, 2, 'add_job and update_job must both take leadChannel');
assert.ok(src.includes("leadChannel: p.leadChannel || ''") && src.includes('if (p.leadChannel) job.leadChannel = p.leadChannel;'), 'Pointy does not save leadChannel');
assert.ok(server.includes('const NEEDS_JOB =') && server.includes('if (hits.length === 1) params.jobId = hits[0].jobId;'), 'a missing jobId is not filled in from the job name');
// The home list must not nag about jobs that already have a tech, and "Send text" must take the
// phone from the job row on the server (never from the browser).
assert.ok(src.includes("add('dispatch', 'No technician yet', allJobs.filter(j => Pipeline.isOpen(j) && !Pipeline.hasTech(j)"), 'home list still nags about jobs that have a tech');
assert.ok(server.includes("app.post('/api/quo-text'") && server.includes(".from('jobs').select('phone').eq('job_id', jobId)"), 'quo-text must read the phone from the job');
const quoRoute = server.slice(server.indexOf("app.post('/api/quo-text'"), server.indexOf('// Remind button on an estimate'));
assert.ok(quoRoute.length > 200 && !quoRoute.includes('body || {}).phone') && !quoRoute.includes('body.phone'), 'quo-text must not take a phone from the browser');
assert.ok(!src.includes('did a good job'), 'review text must not be conditional');

console.log('pointy-tech: PASS');
