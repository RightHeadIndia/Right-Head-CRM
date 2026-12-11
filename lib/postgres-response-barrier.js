'use strict';

function waitForPostgresWrites(req, res, flush) {
  const originalJson = res.json.bind(res);
  const originalSend = res.send.bind(res);
  const sendJson = body => {
    const currentSend = res.send;
    res.send = originalSend;
    try { return originalJson(body); }
    finally { res.send = currentSend; }
  };
  const sendDatabaseError = (error, continueRead) => {
    if (res.headersSent) return;
    if (error.code === 'CRM_CONCURRENT_UPDATE') {
      // A failed concurrent write must not turn unrelated reads into errors.
      // The database layer has already refreshed its cache before rejecting.
      if (req.method === 'GET') return continueRead();
      res.statusCode = 409;
      sendJson({ error: error.message });
      return;
    }
    console.error('CRM PostgreSQL write failed:', error.message);
    res.statusCode = 503;
    sendJson({ error: 'Database write failed. Please retry after the database connection is restored.' });
  };

  res.json = body => {
    flush().then(() => sendJson(body)).catch(error => sendDatabaseError(error, () => sendJson(body)));
    return res;
  };
  res.send = body => {
    flush().then(() => originalSend(body)).catch(error => sendDatabaseError(error, () => originalSend(body)));
    return res;
  };
}

module.exports = { waitForPostgresWrites };
