import 'package:curenet/core/auth_provider.dart';
import 'dart:io';
import 'package:flutter_test/flutter_test.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:curenet/core/data_mode.dart';
import 'package:curenet/services/jeevant_session.dart';
import 'package:curenet/services/ocr_service.dart';

void main() {
  test('Demo transactions cannot establish a patient session', () async {
    FlutterSecureStorage.setMockInitialValues({});
    final auth = AuthProvider();
    await expectLater(auth.verifyOtp('demo_txn', '123456'), throwsStateError);
    expect(auth.isAuthenticated, isFalse);
    expect(
      AuthProvider.verifiedOwner('12-1234-5678-9012'),
      isNot(AuthProvider.verifiedOwner('34-1234-5678-9012')),
    );
  });
  test('Only TLS and local development endpoints accept keys', () {
    expect(JeevantSession.allowed(Uri.parse('http://example.org')), isFalse);
    expect(JeevantSession.allowed(Uri.parse('https://example.org')), isTrue);
  });
  test(
    'Flutter reads corrected patient results from the temporary server',
    () async {
      SharedPreferences.setMockInitialValues({});
      FlutterSecureStorage.setMockInitialValues({});
      DataMode.setUser('user_123456');
      await JeevantSession.connect(Platform.environment['TEST_PATIENT_KEY']!);
      final records = await OcrService.getLiveMergedRecords();
      final report = records.firstWhere(
        (r) => r['title'] == 'Reviewed lab report R2',
      );
      expect(report['uiData']['lab_results'][0]['value'], '92');
      expect(report['date'], '2026-01-01');
      DataMode.setUser('user_999999');
      await expectLater(JeevantSession.headers(), throwsStateError);
    },
    skip: !Platform.environment.containsKey('TEST_PATIENT_KEY'),
  );
}
