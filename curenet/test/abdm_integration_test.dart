import 'dart:convert';
import 'package:flutter_test/flutter_test.dart';
import 'package:curenet/core/abdm_crypto.dart';
import 'package:curenet/services/fhir_service.dart';

void main() {
  group('ABDM M1 & M2 Integration Tests', () {
    
    test('M1: RSA Encryption with OAEP/SHA-1', () {
      const publicKey = '''-----BEGIN PUBLIC KEY-----
MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA6W+7qb86bxfEFAHXKQQO
tEDOVSqLgzNBVXVawYEDNhHsGdTWqTvb605gWCr+bIYf3GDp9Xwey07AfunSAuL+
5KI6UsrqgI/xNTHFOghEjmW1XUO6Y9sW75bSHaxoD2UFQLzWyHlCGqfxH0h+shoA
mpqAJ/Pa0tcjfW/frWkJqGxLGy87KhbNPJcRr+5DruNXrscl08Y49UWzZohdz/2l
TlTwebsOjPLTLRm+AEiWEclts0GIqrY6kT5b+sHFjrTgcSaU2QpZhU7X6yZU5SNQ
edffQWYnQrKCJHQ8wgk1vuMeVlr70xrG3b6bk3SJXzEteyRXrYFhIXACoBh1dhkV
wQIDAQAB
-----END PUBLIC KEY-----''';
      final encrypted = AbdmCrypto.encryptRsa('12341234123412', publicKey);
      expect(base64Decode(encrypted), hasLength(256));
    });

    test('M2: FHIR R4 Bundle Generation', () {
      final bundle = FhirService.createPrescriptionBundle(
        patientId: 'P123',
        doctorId: 'D456',
        prescriptionText: 'Paracetamol 500mg',
        date: DateTime.now(),
      );
      
      final bundleJson = bundle.toJson();
      expect(bundleJson['resourceType'], 'Bundle');
      expect(bundleJson['entry'], isList);
      print('FHIR R4 Bundle generated successfully.');
    });

    test('M2: ECDH Key Exchange (Curve25519)', () async {
      final aliceKeyPair = await AbdmCrypto.generateEcdhKeyPair();
      final bobKeyPair = await AbdmCrypto.generateEcdhKeyPair();
      
      final alicePublic = await aliceKeyPair.extractPublicKey();
      final bobPublic = await bobKeyPair.extractPublicKey();
      
      final secretAlice = await AbdmCrypto.deriveSharedSecret(aliceKeyPair, bobPublic);
      final secretBob = await AbdmCrypto.deriveSharedSecret(bobKeyPair, alicePublic);
      
      expect(secretAlice, secretBob); // Key agreement
      print('ECDH Shared Secret Agreement: Success');
    });

    test('M2: AES-GCM 256 Data Encryption', () async {
      final secret = List.generate(32, (i) => i); // 256-bit key
      final iv = List.generate(12, (i) => i);     // 96-bit IV
      const plainText = '{"clinical_data": "sensitive"}';
      
      final encrypted = await AbdmCrypto.encryptAesGcm(plainText, secret, iv);
      expect(encrypted.bytes, isNotEmpty);
      print('AES-GCM Encryption success.');
    });
  });
}
