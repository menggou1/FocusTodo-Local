async function installV3ExportProbe(page) {
    await page.evaluate(() => {
        const native = Object.getOwnPropertyDescriptor(Worker.prototype, 'onmessage');
        const post = Worker.prototype.postMessage, terminate = Worker.prototype.terminate;
        const jobs = new WeakMap();
        const probe = window.v3ExportProbe = { hold: false, fail: false, held: [], jobs: [] };
        Worker.prototype.postMessage = function (message, ...args) {
            if (message?.type === 'export') {
                const job = { phases: [], terminated: false };
                jobs.set(this, job);
                probe.jobs.push(job);
                if (probe.fail) { probe.fail = false; throw new Error('Synthetic export worker startup failure'); }
            }
            return post.call(this, message, ...args);
        };
        Worker.prototype.terminate = function () {
            const job = jobs.get(this);
            if (job) job.terminated = true;
            return terminate.call(this);
        };
        Object.defineProperty(Worker.prototype, 'onmessage', {
            configurable: true, get: native.get,
            set(handler) {
                native.set.call(this, event => {
                    const job = jobs.get(this);
                    if (job && event.data.type === 'phase') job.phases.push(event.data.phase);
                    if (job && event.data.type === 'exported' && probe.hold) {
                        probe.held.push(() => handler.call(this, event));
                    } else handler.call(this, event);
                });
            },
        });
    });
}

module.exports = { installV3ExportProbe };
