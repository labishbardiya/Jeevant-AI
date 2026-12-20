# Jeevant integration branch

Use synthetic data only. The full workspace is served from the Node server at /workspace. The separate run.command launches an offline review demo without database access.

## Local verification

Install Flutter, Node 24, Chrome, Python 3.10+, Poppler and Tesseract with English data. From curenet run flutter pub get, flutter test, then cd backend and npm ci --ignore-scripts. Run BROWSER_TEST=1 FLUTTER_TEST=1 npm test. The suite creates disposable credentials and a temporary MongoDB instance. First run downloads MongoDB. No live ABDM or payment calls are required.

## Integration

Use a dedicated test MONGO_URI and JEEVANT_PRINCIPALS. The latter is JSON mapping each SHA-256 hex digest of a random 32-byte base64url key to a principal. Keep keys and digests outside version control. Generate independent keys per actor and patient. Example principal values follow.

    {"facility":"east","owner":"user_123456","role":"patient"}
    {"facility":"east","owner":"user_123456","role":"reviewer","actor":"staff01","paidUntil":"2027-01-01T00:00:00Z"}
    {"facility":"east","owner":"user_123456","role":"doctor","actor":"doctor01"}

Start npm start in backend. The default bind is loopback. Use HTTPS for network clients. The Docker build context and Render service root must be curenet. Keep ALLOW_EXTERNAL_AI unset to disable external vision and embeddings in the backend. Flutter chat and speech integrations have separate controls.

Open /workspace, enter the reviewer key, import up to 20 synthetic files, verify each row and confirm patient ID, reference and date. Unsubmitted edits disappear on reload. CSV downloads remain on disk. A reviewer can access reviewed history for one patient and cannot approve doctor access. paidUntil is a manual entitlement, not payment processing.

Launch Flutter with --dart-define=BACKEND_URL pointing to the test API. Under Profile connect a patient key matching the active account. Reopen Records. In /portal enter the scoped doctor key before scanning. Approval grants that doctor access to the patient's records for up to 30 minutes. Revocation blocks subsequent requests. Already downloaded data cannot be recalled.

## Release gates

Rotate the legacy sandbox secret and move provider credentials behind server-side authentication. Replace static provisioning with scoped expiring server sessions and audit the migration. New Flutter accounts use abha_ followed by a SHA-256 hex digest of the verified 14-digit ABHA. Copy the exact account shown in Profile when provisioning. The user_123456 owner in these examples is a synthetic test fixture only. Legacy phone-suffix accounts cannot be restored automatically. Existing unscoped records remain inaccessible. Review clinical data handling, backups, deletion, access logs and consent. Validate OCR against representative documents and never treat machine readings as verified. The in-process scan worker has no durable retry queue. The experimental TrOCR adapter requires a separately installed Hugging Face runtime and is outside the production image.

Configure Android signing with ANDROID_KEYSTORE, ANDROID_STORE_PASSWORD, ANDROID_KEY_ALIAS and ANDROID_KEY_PASSWORD. Confirm the application ID before distribution. Test signed Android and iOS builds on hardware. Complete ABDM validation, provider billing and deployment checks before accepting real records.

## Offline payment reconciliation

Omit paidUntil from reviewer keys to enforce database-backed facility subscriptions. A future paidUntil explicitly grants temporary access independent of payments. After independently confirming payment, a trusted operator can run the following from backend against a dedicated test database. This example records INR 1,499 in paise and grants access for the specified UTC interval. Use unique merchant references. This command does not collect money, issue a tax invoice or schedule renewal.

    node scripts/record-payment.js east TEST-0001 149900 2027-01-01 2027-02-01 operator1
