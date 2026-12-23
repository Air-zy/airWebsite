const MultiYearStatusLog = require('./MultiYearStatusLog.js');
const { analyze, backIn } = require('./forecastStatus.js');
const cached = require('../../routes/api/cached.js');
const statusDoc = require('../../firebase/azyFirebase.js').statusDoc

const getStatusLog = cached('status', async () => {
    console.log('[Status Tracker] loading existing status');
    return MultiYearStatusLog.deserialize((await statusDoc.get()).data().log);
}, 10 * 60 * 1000);

// analyze walks every stored hour, so only redo it when the log reloads
let analyzed = null; // { log, result }
async function getAnalysis() {
    const log = await getStatusLog();
    if (analyzed?.log !== log) analyzed = { log, result: analyze(log) };
    return analyzed.result;
}

//

async function getLastOnline() {
    try {
        const statusLog = await getStatusLog();
        const lastOnline = statusLog.getLastOnline();

        const minsAgo = Math.floor((Date.now() - lastOnline.getTime()) / 60000)

        return {
            lastOn: lastOnline.toISOString(),
            minsAgo: minsAgo,
            // not seen this hour, so guess when
            backIn: minsAgo >= 60 ? backIn(await getAnalysis()) : undefined,
        };
    } catch (err) {
        console.error('[Status Tracker] ERROR:', err);
    }
}

// ends on the current hour, so the grid never trails into the future
async function getRollingStatus(days) {
    const statusLog = await getStatusLog();
    const now = new Date();
    const hours = days * 24;

    const currentHour = Date.UTC(
        now.getUTCFullYear(),
        now.getUTCMonth(),
        now.getUTCDate(),
        now.getUTCHours()
    );

    const start = new Date(currentHour - (hours - 1) * 3600000);
    return statusLog.getHourlyStatusLog(start, hours).toJSON();
}

module.exports = { getStatusLog, getAnalysis, getLastOnline, getRollingStatus };