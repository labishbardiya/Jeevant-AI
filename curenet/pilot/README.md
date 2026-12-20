# Jeevant Review

Run run.command on macOS with Python 3.10+, Poppler and Tesseract installed. The server binds to localhost on a random port. Stop with Ctrl+C. Only use trusted synthetic fixtures. Local processes can access this demo. Closing or refreshing the page loses the queue. CSV downloads remain on disk.

Review up to 20 files, 8 MB each. Text PDFs up to ten pages and PNG/JPEG images are supported. Compare with the original, add missing rows and verify every value. The parser handles simple numeric rows only. The inbox runs independently of MongoDB and the mobile application.

## Backend branch compatibility

The Node backend requires a bearer token on every API route. JEEVANT_PRINCIPALS is a JSON object mapping the lowercase SHA-256 hex digest of each random 32-byte base64url token to {"facility":"east","owner":"alice"}. Provision server-side for controlled tests only. Keep tokens out of source and logs. Require TLS outside loopback. Remove a mapping and restart to revoke it.

Legacy IDs require a verified migration to v1:facility:owner. Anonymous requests, old QR payloads and cross-owner doctor sharing are blocked. Do not deploy before client authentication, delegated access, migration and database integration tests. The existing Flutter and portal clients do not provision tokens. LOCAL_LLM=1 enables the optional Python parser. This switch does not disable other external backend processing.

From backend run node --test tests/scope.test.js and node tests/synthetic_test.js after installing dependencies. From curenet run flutter test.
