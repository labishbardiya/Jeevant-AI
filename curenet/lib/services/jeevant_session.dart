import 'dart:convert';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:http/http.dart' as http;
import '../core/app_config.dart';
import '../core/data_mode.dart';

class JeevantSession {
  static const _storage = FlutterSecureStorage();
  static String get _key =>
      'jeevant:${AppConfig.backendUrl}:${DataMode.activeUserId}';

  static bool allowed(Uri uri) =>
      uri.scheme == 'https' ||
      (uri.scheme == 'http' &&
          ['127.0.0.1', 'localhost', '10.0.2.2'].contains(uri.host));

  static Future<void> connect(String token) async {
    final url = Uri.parse('${AppConfig.backendUrl}/api/workspace/session');
    final owner = DataMode.activeUserId;
    if (!allowed(url) || owner == 'user' || DataMode.isDemo.value) {
      throw StateError('Sign in and use a secure server.');
    }
    final request = http.Request('GET', url)..followRedirects = false;
    request.headers['Authorization'] = 'Bearer $token';
    final response = await http.Response.fromStream(
      await request.send().timeout(const Duration(seconds: 8)),
    );
    if (response.statusCode != 200) throw StateError('Connection denied');
    final identity = jsonDecode(response.body);
    if (identity['role'] != 'patient' ||
        identity['owner'] != owner ||
        owner != DataMode.activeUserId) {
      throw StateError('Account mismatch');
    }
    await _storage.write(key: _key, value: token);
  }

  static Future<Map<String, String>> headers() async {
    final key = _key;
    final token = await _storage.read(key: key);
    if (token == null ||
        key != _key ||
        !allowed(Uri.parse(AppConfig.backendUrl))) {
      throw StateError('Connect Jeevant in Profile');
    }
    return {'Authorization': 'Bearer $token'};
  }
}
