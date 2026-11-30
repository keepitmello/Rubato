-- The Android app's Firebase Cloud Messaging registration token. A phone has APNs tokens or this one.
ALTER TABLE devices ADD COLUMN fcm_token TEXT;
CREATE UNIQUE INDEX devices_fcm_token ON devices (fcm_token) WHERE fcm_token IS NOT NULL;
