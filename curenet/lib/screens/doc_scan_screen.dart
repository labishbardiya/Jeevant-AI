import '../services/jeevant_session.dart';
import 'dart:io';
import 'dart:async';
import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:flutter/foundation.dart' show debugPrint, kIsWeb;
import 'package:image_picker/image_picker.dart';
import 'package:file_picker/file_picker.dart';
import 'package:camera/camera.dart';
import 'package:http/http.dart' as http;
import 'package:permission_handler/permission_handler.dart';
import '../core/bottom_nav.dart';
import '../core/translated_text.dart';
import 'scan_result_screen.dart';
import '../core/app_config.dart';
import 'package:shared_preferences/shared_preferences.dart';

class DocScanScreen extends StatefulWidget {
  const DocScanScreen({super.key});

  @override
  State<DocScanScreen> createState() => _DocScanScreenState();
}

class _DocScanScreenState extends State<DocScanScreen> with SingleTickerProviderStateMixin {
  late AnimationController _scanController;
  late Animation<double> _scanAnimation;

  CameraController? _cameraController;
  List<CameraDescription>? _cameras;
  bool _isCameraInitialized = false;
  bool _isFlashOn = false;

  XFile? _pickedFile; 
  final ImagePicker _picker = ImagePicker();
  
  bool _isUploading = false;
  bool _isProcessing = false;
  String _statusText = "Scan prescriptions, reports & documents";

  String get _ocrApiUrl => AppConfig.ocrApiUrl;

  @override
  void initState() {
    super.initState();
    _scanController = AnimationController(
      duration: const Duration(seconds: 2),
      vsync: this,
    )..repeat(reverse: true);

    _scanAnimation = Tween<double>(begin: 0.1, end: 0.9).animate(_scanController);
    
    if (!kIsWeb) {
      _initCamera();
    }
  }

  Future<void> _initCamera() async {
    var status = await Permission.camera.request();
    if (status.isGranted) {
      try {
        _cameras = await availableCameras();
        if (_cameras != null && _cameras!.isNotEmpty) {
          _cameraController = CameraController(
            _cameras!.first,
            ResolutionPreset.high,
            enableAudio: false,
          );
          await _cameraController!.initialize();
          if (mounted) setState(() => _isCameraInitialized = true);
        }
      } catch (e) {
        debugPrint("Camera initialization error: $e");
      }
    } else {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('Camera permission is disabled. Please enable it in Settings.')),
        );
      }
    }
  }

  @override
  void dispose() {
    _scanController.dispose();
    _cameraController?.dispose();
    super.dispose();
  }

  Future<void> _toggleFlash() async {
    if (_cameraController == null || !_isCameraInitialized) return;
    try {
      if (_isFlashOn) {
        await _cameraController!.setFlashMode(FlashMode.off);
      } else {
        await _cameraController!.setFlashMode(FlashMode.torch);
      }
      setState(() => _isFlashOn = !_isFlashOn);
    } catch (e) {
      debugPrint("Flash toggle error: $e");
    }
  }

  Future<void> _captureFromCamera() async {
    if (_cameraController == null || !_isCameraInitialized || _isUploading) return;
    try {
      final XFile photo = await _cameraController!.takePicture();
      setState(() => _pickedFile = photo);
      // Turn off flash if it was on
      if (_isFlashOn) _toggleFlash();
      
      _uploadXFile(photo);
    } catch (e) {
      debugPrint("Capture error: $e");
    }
  }

  Future<void> _pickFromGallery() async {
    try {
      final XFile? photo = await _picker.pickImage(
        source: ImageSource.gallery,
        maxWidth: 1600,
        maxHeight: 1600,
        imageQuality: 85,
      );

      if (photo != null) {
        setState(() => _pickedFile = photo);
        // Turn off flash if it was on
        if (_isFlashOn) _toggleFlash();
        _uploadXFile(photo);
      }
    } catch (e) {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('Failed to open gallery: $e')),
      );
    }
  }

  Future<void> _pickPdfFile() async {
    try {
      final result = await FilePicker.pickFile(
        type: FileType.custom,
        allowedExtensions: ['pdf'],
      );

      if (result == null || !mounted) return;
      final length = await result.length();
      if (length != null && length > 10 * 1024 * 1024) {
        throw const FormatException('PDF exceeds 10 MB');
      }
      final file = result.xFile;
      if (!mounted) return;
      setState(() => _pickedFile = file);
      await _uploadXFile(file);
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('Failed to pick PDF: $e')),
        );
      }
    }
  }

  Future<void> _uploadXFile(XFile file) async {
    setState(() {
      _isUploading = true;
      _statusText = "Uploading document to Jeevant...";
    });

    try {
      final prefs = await SharedPreferences.getInstance();
      final patientName = prefs.getString('patient_name') ?? '';

      var request = http.MultipartRequest('POST', Uri.parse('$_ocrApiUrl/scan'));
      // Tag the record with the active user identity
      request.headers.addAll(await JeevantSession.headers());
      request.followRedirects = false;
      if (patientName.isNotEmpty) {
        request.fields['patientName'] = patientName;
      }
      if (kIsWeb || file.name.toLowerCase().endsWith('.pdf')) {
        final bytes = await file.readAsBytes();
        if (bytes.length > 10 * 1024 * 1024) throw const FormatException('File exceeds 10 MB');
        request.files.add(http.MultipartFile.fromBytes('file', bytes, filename: file.name));
      } else {
        request.files.add(await http.MultipartFile.fromPath('file', file.path));
      }

      var streamedResponse = await request.send();
      var response = await http.Response.fromStream(streamedResponse);

      if (response.statusCode == 202) {
        var jsonResponse = jsonDecode(response.body);
        String jobId = jsonResponse['data']['jobId'];
        
        setState(() {
          _isUploading = false;
          _isProcessing = true;
          _statusText = "Processing OCR Payload. Please wait...";
        });

        _listenForSSE(jobId);
      } else {
        throw Exception('Server rejected upload (${response.statusCode}).');
      }
    } catch (e) {
      setState(() {
        _isUploading = false;
        _pickedFile = null; // Reset to show camera again
        _statusText = "Upload Failed! Try again.";
      });
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text("Upload Failed. Please ensure sufficient lighting and that the document is a valid medical record."),
          backgroundColor: Colors.red,
          duration: Duration(seconds: 4),
        ),
      );
    }
  }

  void _listenForSSE(String jobId) async {
    try {
      final request = http.Request('GET', Uri.parse('$_ocrApiUrl/stream/$jobId'));
      request.headers.addAll(await JeevantSession.headers());
      request.followRedirects = false;
      final client = http.Client();
      final response = await client.send(request);

      if (response.statusCode != 200) {
        throw Exception('Stream returned ${response.statusCode}');
      }

      // Buffer for accumulating partial SSE chunks
      StringBuffer sseBuffer = StringBuffer();
      bool completed = false;

      // 60s timeout — never hang forever
      final timeout = Timer(const Duration(seconds: 60), () {
        if (!completed && mounted) {
          client.close();
          setState(() {
            _isProcessing = false;
            _pickedFile = null;
            _statusText = "Request timed out. Please try again.";
          });
          ScaffoldMessenger.of(context).showSnackBar(
            const SnackBar(
              content: Text("Processing timed out. The server may be busy. Please try again."),
              backgroundColor: Colors.orange,
              duration: Duration(seconds: 5),
            ),
          );
        }
      });

      response.stream.transform(utf8.decoder).listen((chunk) {
        sseBuffer.write(chunk);
        
        // Process complete SSE events (delimited by double newline)
        String buffer = sseBuffer.toString();
        while (buffer.contains('\n\n')) {
          int idx = buffer.indexOf('\n\n');
          String event = buffer.substring(0, idx);
          buffer = buffer.substring(idx + 2);
          
          for (var line in event.split('\n')) {
            if (line.startsWith('data: ')) {
              final jsonStr = line.substring(6).trim();
              if (jsonStr.isEmpty) continue;
              try {
                final jsonData = jsonDecode(jsonStr);
                if (jsonData['status'] == 'connected') continue;
                
                if (jsonData['status'] == 'success') {
                  completed = true;
                  timeout.cancel();
                  client.close();

                  // Check for name mismatch warning
                  final uiData = jsonData['data']['ui_data'] ?? {};
                  final nameMismatch = uiData['name_mismatch'] == true;
                  final detectedName = uiData['detected_patient_name'] ?? '';
                  
                  setState(() {
                    _isProcessing = false;
                    _statusText = "ABDM FHIR Bundle Ready!";
                  });

                  if (mounted) {
                    // Show name mismatch warning if detected
                    if (nameMismatch && detectedName.isNotEmpty) {
                      ScaffoldMessenger.of(context).showSnackBar(
                        SnackBar(
                          content: Text("⚠️ Name mismatch: Document belongs to \"$detectedName\". Please verify."),
                          backgroundColor: Colors.orange,
                          duration: const Duration(seconds: 5),
                        ),
                      );
                    } else {
                      ScaffoldMessenger.of(context).showSnackBar(
                        const SnackBar(
                          content: Row(
                            children: [
                              Icon(Icons.check_circle, color: Colors.white, size: 20),
                              SizedBox(width: 8),
                              Text("Document processed successfully!"),
                            ],
                          ),
                          backgroundColor: Colors.green,
                          duration: Duration(seconds: 3),
                        ),
                      );
                    }

                    Navigator.pushReplacement(
                      context,
                      MaterialPageRoute(
                        builder: (context) => ScanResultScreen(
                          uiData: uiData,
                          fhirBundle: jsonData['data']['fhir_bundle'] ?? jsonData['data']['fhirBundle'] ?? {},
                          abdmContext: jsonData['data']['abdmContext'] ?? {},
                          imagePath: _pickedFile?.path,
                        ),
                      ),
                    );
                  }
                } else if (jsonData['status'] == 'error') {
                  completed = true;
                  timeout.cancel();
                  client.close();

                  final errorCode = jsonData['data']['error_code'] ?? '';
                  String errorMsg;
                  IconData errorIcon = Icons.error_outline;
                  Color errorColor = Colors.red;

                  if (errorCode == 'NOT_MEDICAL') {
                    errorMsg = "This doesn't appear to be a medical document. Please scan a valid prescription, lab report, or clinical document.";
                    errorIcon = Icons.description_outlined;
                    errorColor = Colors.orange;
                  } else if (errorCode == 'POOR_LIGHTING') {
                    errorMsg = "Image quality is too poor. Tips:\n• Use adequate lighting\n• Hold camera steady\n• Avoid shadows on document\n• Place document on a flat surface";
                    errorIcon = Icons.wb_sunny_outlined;
                    errorColor = Colors.amber.shade700;
                  } else {
                    errorMsg = jsonData['data']['error'] ?? "Processing failed. Please try again.";
                  }
                  
                  setState(() {
                    _isProcessing = false;
                    _pickedFile = null;
                    _statusText = "Processing failed. Please try again.";
                  });
                  if (mounted) {
                    ScaffoldMessenger.of(context).showSnackBar(
                      SnackBar(
                        content: Row(
                          children: [
                            Icon(errorIcon, color: Colors.white, size: 20),
                            const SizedBox(width: 8),
                            Expanded(child: Text(errorMsg)),
                          ],
                        ),
                        backgroundColor: errorColor,
                        duration: const Duration(seconds: 6),
                      ),
                    );
                  }
                }
              } catch (e) {
                // Incomplete JSON — will be completed in next chunk
              }
            }
          }
        }
        sseBuffer = StringBuffer()..write(buffer);
      }, onError: (err) {
        if (!completed) {
          timeout.cancel();
          client.close();
          setState(() {
            _isProcessing = false;
            _pickedFile = null;
            _statusText = "Stream disconnected.";
          });
        }
      });
    } catch (e) {
      setState(() {
        _isProcessing = false;
        _pickedFile = null;
        _statusText = "Connection failed. Please try again.";
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: const Color(0xFFF5F7FA),
      body: Column(
        children: [
          // Header
          Container(
            padding: const EdgeInsets.fromLTRB(20, 44, 20, 16),
            decoration: const BoxDecoration(
              gradient: LinearGradient(
                colors: [Color(0xFF0D2240), Color(0xFF1A3A5C)],
              ),
            ),
            child: Row(
              children: [
                GestureDetector(
                  onTap: () => Navigator.pop(context),
                  child: const Text("←", style: TextStyle(fontSize: 26, color: Colors.white)),
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      const TranslatedText("Scan & Upload",
                        style: TextStyle(fontSize: 20, fontWeight: FontWeight.w900, color: Colors.white),
                      ),
                      TranslatedText(_statusText,
                        style: const TextStyle(fontSize: 12, color: Color(0xFF00C4C4)),
                        maxLines: 2,
                        overflow: TextOverflow.ellipsis,
                      ),
                    ],
                  ),
                ),
              ],
            ),
          ),

          Expanded(
            child: (_isUploading || _isProcessing)
                ? _buildLoadingState()
                : _buildScannerView(),
          ),
        ],
      ),

      // Bottom Navigation
      bottomNavigationBar: CureNetBottomNav(context: context, activeIndex: 2),
    );
  }

  Widget _buildLoadingState() {
    final bool isPdf = _pickedFile != null && _pickedFile!.name.toLowerCase().endsWith('.pdf');

    return Center(
      child: Column(
        mainAxisAlignment: MainAxisAlignment.center,
        children: [
          if (_pickedFile != null && !kIsWeb) ...[
            if (isPdf)
              // PDF files can't be rendered as images — show a document icon
              Container(
                height: 200,
                width: 160,
                decoration: BoxDecoration(
                  color: const Color(0xFFF5F7FA),
                  borderRadius: BorderRadius.circular(20),
                  border: Border.all(color: const Color(0xFF00A3A3).withValues(alpha: 0.3)),
                ),
                child: Column(
                  mainAxisAlignment: MainAxisAlignment.center,
                  children: [
                    const Icon(Icons.picture_as_pdf, color: Color(0xFFFF6B6B), size: 64),
                    const SizedBox(height: 12),
                    Text(
                      _pickedFile!.name,
                      style: const TextStyle(fontSize: 12, color: Color(0xFF5A6880), fontWeight: FontWeight.w600),
                      textAlign: TextAlign.center,
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                    ),
                  ],
                ),
              )
            else
              ClipRRect(
                borderRadius: BorderRadius.circular(20),
                child: Image.file(File(_pickedFile!.path), height: 300, fit: BoxFit.cover),
              ),
            const SizedBox(height: 32),
          ],
          const CircularProgressIndicator(color: Color(0xFF00A3A3)),
          const SizedBox(height: 16),
          TranslatedText(
             _isUploading ? "Uploading Document securely..." : "Processing OCR into FHIR Bundle...",
             style: const TextStyle(fontWeight: FontWeight.bold, color: Color(0xFF0D2240), fontSize: 16),
          )
        ],
      ),
    );
  }

  Widget _buildScannerView() {
    return Stack(
      children: [
        // 1. Live Camera Preview
        if (_isCameraInitialized && _cameraController != null)
          Positioned.fill(
            child: CameraPreview(_cameraController!),
          )
        else
          Container(
            color: Colors.black,
            child: const Center(child: CircularProgressIndicator(color: Color(0xFF00A3A3))),
          ),
          
        // 2. Translucent Overlay with Cutout
        Positioned.fill(
          child: Column(
            children: [
              Container(height: 60, color: Colors.black54),
              Expanded(
                child: Row(
                  children: [
                    Container(width: 30, color: Colors.black54),
                    Expanded(
                      child: Stack(
                        children: [
                          // Transparent Center
                          Container(
                            decoration: BoxDecoration(
                              border: Border.all(color: const Color(0xFF00A3A3), width: 2),
                              borderRadius: BorderRadius.circular(16),
                            ),
                          ),
                          // Scanning Laser Animation
                          AnimatedBuilder(
                            animation: _scanAnimation,
                            builder: (context, child) {
                              return Align(
                                alignment: FractionalOffset(0.5, _scanAnimation.value),
                                child: Container(
                                  height: 2,
                                  decoration: const BoxDecoration(
                                    gradient: LinearGradient(
                                      colors: [Colors.transparent, Color(0xFF00A3A3), Colors.transparent],
                                    ),
                                  ),
                                ),
                              );
                            },
                          ),
                          // Corner brackets
                          Positioned(top: 0, left: 0, child: _cornerBracket()),
                          Positioned(top: 0, right: 0, child: _cornerBracket(rotate: true)),
                          Positioned(bottom: 0, left: 0, child: _cornerBracket(rotate: true, bottom: true)),
                          Positioned(bottom: 0, right: 0, child: _cornerBracket(bottom: true)),
                        ],
                      ),
                    ),
                    Container(width: 30, color: Colors.black54),
                  ],
                ),
              ),
              Container(height: 180, color: Colors.black54), // Room for bottom controls
            ],
          ),
        ),

        // 3. User Instructions Overlay
        Positioned(
          top: 80,
          left: 40,
          right: 40,
          child: Container(
            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
            decoration: BoxDecoration(
              color: Colors.black87,
              borderRadius: BorderRadius.circular(12),
              border: Border.all(color: const Color(0xFF00A3A3).withValues(alpha: 0.3)),
            ),
            child: const Column(
              children: [
                TranslatedText("Point camera at document",
                  style: TextStyle(fontSize: 14, fontWeight: FontWeight.w700, color: Color(0xFF00C4C4)),
                  textAlign: TextAlign.center,
                ),
                SizedBox(height: 6),
                TranslatedText("Align prescriptions, lab reports, X-Rays, or QR codes within the frame. Ensure sufficient lighting. Documents are automatically sorted.",
                  style: TextStyle(fontSize: 11, color: Colors.white70, height: 1.4),
                  textAlign: TextAlign.center,
                ),
              ],
            ),
          ),
        ),

        // 4. Capture & Tools Overlay (Bottom Area)
        Positioned(
          bottom: 30,
          left: 0,
          right: 0,
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              // Main controls row
              Row(
                mainAxisAlignment: MainAxisAlignment.spaceEvenly,
                children: [
                  // Gallery Button
                  _controlButton(
                    icon: Icons.photo_library,
                    label: 'Gallery',
                    onTap: _pickFromGallery,
                  ),
                  
                  // Capture Button
                  GestureDetector(
                    onTap: _captureFromCamera,
                    child: Container(
                      width: 74,
                      height: 74,
                      padding: const EdgeInsets.all(4),
                      decoration: BoxDecoration(
                        shape: BoxShape.circle,
                        border: Border.all(color: const Color(0xFF00A3A3), width: 3),
                      ),
                      child: Container(
                        decoration: const BoxDecoration(
                          color: Color(0xFF00A3A3),
                          shape: BoxShape.circle,
                        ),
                        child: const Icon(Icons.camera_alt, color: Colors.white, size: 32),
                      ),
                    ),
                  ),

                  // Torch/Flash Button
                  _controlButton(
                    icon: _isFlashOn ? Icons.flash_on : Icons.flash_off,
                    label: 'Flash',
                    onTap: _toggleFlash,
                    isActive: _isFlashOn,
                  ),
                ],
              ),

              const SizedBox(height: 16),

              // PDF Upload Button
              GestureDetector(
                onTap: _pickPdfFile,
                child: Container(
                  margin: const EdgeInsets.symmetric(horizontal: 60),
                  padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 12),
                  decoration: BoxDecoration(
                    color: Colors.white.withValues(alpha: 0.12),
                    borderRadius: BorderRadius.circular(30),
                    border: Border.all(color: Colors.white.withValues(alpha: 0.25)),
                  ),
                  child: const Row(
                    mainAxisAlignment: MainAxisAlignment.center,
                    children: [
                      Icon(Icons.picture_as_pdf, color: Color(0xFFFF6B6B), size: 20),
                      SizedBox(width: 8),
                      Text(
                        'Upload PDF Report',
                        style: TextStyle(
                          color: Colors.white,
                          fontSize: 13,
                          fontWeight: FontWeight.w700,
                        ),
                      ),
                    ],
                  ),
                ),
              ),
            ],
          ),
        ),
      ],
    );
  }

  Widget _cornerBracket({bool rotate = false, bool bottom = false}) {
    return Transform.rotate(
      angle: rotate ? (bottom ? 1.57 : -1.57) : 0,
      child: const Icon(Icons.square_outlined, size: 28, color: Color(0xFF00A3A3)),
    );
  }

  Widget _controlButton({
    required IconData icon,
    required String label,
    required VoidCallback onTap,
    bool isActive = false,
  }) {
    return GestureDetector(
      onTap: onTap,
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Container(
            padding: const EdgeInsets.all(14),
            decoration: BoxDecoration(
              color: isActive ? const Color(0xFF00A3A3) : Colors.white.withValues(alpha: 0.15),
              shape: BoxShape.circle,
            ),
            child: Icon(icon, color: Colors.white, size: 24),
          ),
          const SizedBox(height: 4),
          Text(
            label,
            style: TextStyle(
              color: Colors.white.withValues(alpha: 0.7),
              fontSize: 10,
              fontWeight: FontWeight.w600,
            ),
          ),
        ],
      ),
    );
  }

}