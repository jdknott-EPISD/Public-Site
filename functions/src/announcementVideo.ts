/**
 * Sends an announcement video to the church TV page (public/tv.html), which saves its own copy.
 *
 * Storage doesn't send the headers that would let the page save the file itself (see also
 * liveStudioVideo.ts). The TV isn't signed in, and these videos are public already, so there is
 * no sign-in here. Only announcement videos can be read.
 *
 * GET https://us-central1-your-firebase-project-id.cloudfunctions.net/announcementVideo?id=<slide id>
 */

import { onRequest } from 'firebase-functions/v2/https';
import * as admin from 'firebase-admin';

export const announcementVideo = onRequest(
  { cors: true, timeoutSeconds: 1800, memory: '256MiB', maxInstances: 5 },
  async (req, res) => {
    if (req.method !== 'GET') { res.status(405).send('Method not allowed'); return; }
    const id = String(req.query.id || '');
    if (!/^[0-9a-f-]{36}$/.test(id)) { res.status(400).send('Bad video id.'); return; }
    try {
      const file = admin.storage().bucket().file(`announcements/${id}.mp4`);
      const [exists] = await file.exists();
      if (!exists) { res.status(404).send('Video not found.'); return; }
      // No Content-Length: only streamed (chunked) answers may be larger than 32 MB
      res.setHeader('Content-Type', 'video/mp4');
      res.setHeader('Cache-Control', 'no-store');
      file.createReadStream()
        .on('error', (error) => {
          console.error('Announcement video read failed:', error);
          if (!res.headersSent) res.status(500).send('Could not read the video.');
          else res.destroy();
        })
        .pipe(res);
    } catch (error) {
      console.error('Announcement video request failed:', error);
      if (!res.headersSent) res.status(500).send('Could not read the video.');
    }
  }
);
