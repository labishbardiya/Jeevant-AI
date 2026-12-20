import 'dart:convert';
import 'package:flutter/material.dart';
import '../services/abdm_service.dart';
import '../services/secure_storage_service.dart';
import '../core/abdm_crypto.dart';
import '../services/biometric_service.dart';
import '../core/data_mode.dart';
import 'package:crypto/crypto.dart';

enum AuthStatus { unauthenticated, authenticating, authenticated, error }

class AuthProvider extends ChangeNotifier {
  AuthStatus _status = AuthStatus.unauthenticated;
  Map<String, dynamic>? _userProfile;
  String? _error;

  AuthStatus get status => _status;
  Map<String, dynamic>? get userProfile => _userProfile;
  String? get error => _error;

  bool get isAuthenticated => _status == AuthStatus.authenticated;

  static String verifiedOwner(String abha) {
    final digits = abha.replaceAll(RegExp(r'[- ]'), '');
    if (!RegExp(r'^\d{14}$').hasMatch(digits)) {
      throw StateError('No verified ABHA number was returned');
    }
    return 'abha_${sha256.convert(utf8.encode(digits))}';
  }

  AuthProvider() {
    _loadSession();
  }

  Future<void> _loadSession() async {
    final token = await SecureStorageService.getAccessToken();
    if (token == null || token.isEmpty || token.startsWith('demo_')) return;
    final saved = await SecureStorageService.getUserProfile();
    if (saved == null) return;
    final profile = jsonDecode(saved) as Map<String, dynamic>;
    final owner = profile['userId'];
    if (owner is! String || !RegExp(r'^abha_[a-f0-9]{64}$').hasMatch(owner))
      return;
    if (profile['sessionUntil'] is! int ||
        profile['sessionUntil'] <= DateTime.now().millisecondsSinceEpoch)
      return;
    _userProfile = profile;
    DataMode.setUser(owner);
    _status = AuthStatus.authenticated;
    notifyListeners();
  }

  // Login flow state (shared with OTP screen via route args)
  String? _lastTxnId;
  String? _lastPublicKey;
  String? _lastMobile;

  String? get lastTxnId => _lastTxnId;
  String? get lastPublicKey => _lastPublicKey;
  String? get lastMobile => _lastMobile;

  Future<void> loginWithMobile(String mobile) async {
    _status = AuthStatus.authenticating;
    _error = null;
    notifyListeners();

    try {
      final keyMap = await AbdmService.getPublicKey();
      final String publicKey = keyMap['publicKey'];
      _lastPublicKey = publicKey;
      _lastMobile = mobile;

      final String encryptedMobile = AbdmCrypto.encryptRsa(mobile, publicKey);

      final result = await AbdmService.requestLoginOtp(
        encryptedAbhaIdOrMobile: encryptedMobile,
      );
      _lastTxnId = result['txnId'] as String?;
      if (_lastTxnId == null || _lastTxnId!.isEmpty)
        throw StateError('Missing transaction');
      _status = AuthStatus.unauthenticated;
    } catch (_) {
      _lastTxnId = null;
      _status = AuthStatus.error;
      _error = 'Could not request a verification code. Try again.';
    }
    notifyListeners();
  }

  Future<void> verifyOtp(
    String txnId,
    String otp, {
    String flow = 'login',
    String? publicKey,
  }) async {
    _status = AuthStatus.authenticating;
    _error = null;
    notifyListeners();

    try {
      Map<String, dynamic> result;

      if (txnId.trim().isEmpty ||
          txnId == 'demo_txn' ||
          txnId == 'dummy_txn' ||
          !RegExp(r'^\d{6}$').hasMatch(otp)) {
        throw StateError('Request a new verification code');
      }
      final String effectivePublicKey =
          publicKey ??
          _lastPublicKey ??
          (await AbdmService.getPublicKey())['publicKey'];
      final String encryptedOtp = AbdmCrypto.encryptRsa(
        otp,
        effectivePublicKey,
      );

      if (flow == 'registration') {
        result = await AbdmService.verifyAadhaarOtpForRegistration(
          txnId: txnId,
          encryptedOtp: encryptedOtp,
        );
      } else if (flow == 'registration_mobile') {
        result = await AbdmService.verifyMobileOtp(
          txnId: txnId,
          encryptedOtp: encryptedOtp,
        );
      } else {
        result = await AbdmService.verifyLoginOtp(
          txnId: txnId,
          encryptedOtp: encryptedOtp,
        );
      }
      final tokens = result['tokens'];
      final token =
          result['token'] ??
          result['x-token'] ??
          (tokens is Map ? tokens['token'] : null);
      if (token is! String ||
          token.trim().isEmpty ||
          token.startsWith('demo_')) {
        throw StateError('Verification did not return a patient token');
      }
      final profile = await AbdmService.getProfile(xToken: token);
      final abha =
          profile['ABHANumber'] ??
          profile['healthIdNumber'] ??
          profile['abhaNumber'];
      final owner = verifiedOwner(abha?.toString() ?? '');
      _userProfile = {
        ...profile,
        'abha': abha,
        'userId': owner,
        'sessionUntil': DateTime.now()
            .add(const Duration(minutes: 15))
            .millisecondsSinceEpoch,
      };
      await SecureStorageService.saveAccessToken(token);
      await SecureStorageService.saveUserProfile(jsonEncode(_userProfile));
      DataMode.setUser(owner);
      _status = AuthStatus.authenticated;
      notifyListeners();
    } catch (e) {
      _status = AuthStatus.error;
      _error = e.toString();
      notifyListeners();
      rethrow;
    }
  }

  Future<void> authenticateWithBiometrics() async {
    final hasBiometrics = await SecureStorageService.isBiometricsEnabled();
    if (!hasBiometrics) return;

    final success = await BiometricService.authenticate(
      reason: 'Confirm your identity to log in to CureNet',
    );

    if (success) {
      await _loadSession();
    }
  }

  Future<void> updateProfile(Map<String, dynamic> newProfile) async {
    // Preserve the userId
    newProfile['sessionUntil'] = _userProfile?['sessionUntil'];
    newProfile['userId'] = _userProfile?['userId'] ?? DataMode.activeUserId;
    _userProfile = newProfile;
    await SecureStorageService.saveUserProfile(jsonEncode(_userProfile));
    notifyListeners();
  }

  Future<void> logout() async {
    await SecureStorageService.clearAll();
    _status = AuthStatus.unauthenticated;
    _userProfile = null;
    // Reset to anonymous identity (not demo persona)
    DataMode.setUser('user');
    notifyListeners();
  }
}
