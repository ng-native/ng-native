// The benchmark workload (benchmarks/WORKLOAD.md) in idiomatic Flutter: a StatefulWidget whose
// state changes go through setState, every row built in a SingleChildScrollView + Column (not
// virtualised), keyed by ValueKey(row.id), and an operation is done at the end of the next frame.
import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:material_ui/material_ui.dart';

const appId = 'flutter';

const adjectives = [
  'pretty', 'large', 'big', 'small', 'tall', 'short', 'long', 'handsome', 'plain', 'quaint', //
  'clean', 'elegant', 'easy', 'angry', 'crazy', 'helpful', 'mushy', 'odd', 'unsightly',
  'adorable', 'important', 'inexpensive', 'cheap', 'expensive', 'fancy',
];
const colours = [
  'red', 'yellow', 'blue', 'green', 'pink', 'brown', 'purple', 'brown', 'white', 'black', //
  'orange',
];
const nouns = [
  'table', 'chair', 'house', 'bbq', 'desk', 'car', 'pony', 'cookie', 'sandwich', 'burger', //
  'pizza', 'mouse', 'keyboard',
];
const tints = [Color(0xFF1C1C1E), Color(0xFF232326), Color(0xFF2A2A33)];
const selectedTint = Color(0xFF0A84FF);

class RowData {
  const RowData(this.id, this.label);
  final int id;
  final String label;
}

int _nextId = 1;

List<RowData> build(int n) {
  return List<RowData>.generate(n, (_) {
    final id = _nextId++;
    return RowData(id, '${adjectives[id % 25]} ${colours[id % 11]} ${nouns[id % 13]}');
  }, growable: false);
}

void main() {
  runApp(const BenchApp());
}

class BenchApp extends StatelessWidget {
  const BenchApp({super.key});

  @override
  Widget build(BuildContext context) {
    return const MaterialApp(
      title: 'Benchmark',
      debugShowCheckedModeBanner: false,
      home: BenchPage(),
    );
  }
}

class BenchPage extends StatefulWidget {
  const BenchPage({super.key});

  @override
  State<BenchPage> createState() => _BenchPageState();
}

class _BenchPageState extends State<BenchPage> {
  List<RowData> _rows = const [];
  int? _selected;

  @override
  void initState() {
    super.initState();
    _BenchClient(this).start();
  }

  void _set(List<RowData> rows, [int? selected]) {
    setState(() {
      _rows = rows;
      _selected = selected;
    });
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: Colors.black,
      body: SafeArea(
        child: Padding(
          padding: const EdgeInsets.all(12),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              const Padding(
                padding: EdgeInsets.only(bottom: 8),
                child: Text('$appId benchmark', style: TextStyle(color: Colors.white, fontSize: 13)),
              ),
              Expanded(
                child: SingleChildScrollView(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      for (final row in _rows)
                        BenchRow(key: ValueKey(row.id), row: row, selected: row.id == _selected),
                    ],
                  ),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class BenchRow extends StatelessWidget {
  const BenchRow({super.key, required this.row, required this.selected});

  final RowData row;
  final bool selected;

  @override
  Widget build(BuildContext context) {
    return Container(
      margin: const EdgeInsets.only(bottom: 4),
      padding: const EdgeInsets.symmetric(vertical: 6, horizontal: 10),
      decoration: BoxDecoration(
        color: selected ? selectedTint : tints[row.id % 3],
        borderRadius: BorderRadius.circular(8),
      ),
      child: Row(
        children: [
          SizedBox(
            width: 60,
            child: Text('${row.id}', style: const TextStyle(color: Color(0xFF8E8E93), fontSize: 12)),
          ),
          Text(row.label, style: const TextStyle(color: Color(0xFFE5E5EA), fontSize: 12)),
        ],
      ),
    );
  }
}

/// The protocol client from benchmarks/harness/reference-client.mjs, ported to Dart.
class _BenchClient {
  _BenchClient(this._page);

  final _BenchPageState _page;
  final _http = HttpClient();
  final _base = Uri.parse('http://127.0.0.1:${Platform.environment['BENCH_PORT'] ?? '51742'}');

  Future<void> _frame() => WidgetsBinding.instance.endOfFrame;

  Future<Object?> _request(String method, String path, [Map<String, Object?>? body]) async {
    final request = await _http.openUrl(method, _base.resolve(path));
    if (body != null) {
      request.headers.contentType = ContentType.json;
      request.write(jsonEncode({'app': appId, ...body}));
    }
    final response = await request.close();
    final text = await response.transform(utf8.decoder).join();
    if (response.statusCode >= 400) throw HttpException('$method $path: ${response.statusCode} $text');
    return text.isEmpty ? null : jsonDecode(text);
  }

  Future<void> _post(String path, Map<String, Object?> body) => _request('POST', path, body);

  /// Setup and run of each operation, as in WORKLOAD.md.
  void _setup(String op) {
    switch (op) {
      case 'create1k' || 'create10k':
        _page._set(const []);
      case 'replace1k' || 'update10th' || 'select' || 'swap' || 'remove' || 'append1k' || 'clear':
        _page._set(build(1000));
      default:
        throw ArgumentError('unknown op $op');
    }
  }

  void _run(String op) {
    final rows = _page._rows;
    final selected = _page._selected;
    switch (op) {
      case 'create1k':
        _page._set(build(1000), selected);
      case 'replace1k':
        _page._set(build(1000), selected);
      case 'update10th':
        _page._set([
          for (var i = 0; i < rows.length; i++)
            i % 10 == 0 ? RowData(rows[i].id, '${rows[i].label} !!!') : rows[i],
        ], selected);
      case 'select':
        _page._set(rows, rows[5].id);
      case 'swap':
        final next = List.of(rows);
        final a = next[1];
        next[1] = next[998];
        next[998] = a;
        _page._set(next, selected);
      case 'remove':
        _page._set(List.of(rows)..removeAt(5), selected);
      case 'create10k':
        _page._set(build(10000), selected);
      case 'append1k':
        _page._set([...rows, ...build(1000)], selected);
      case 'clear':
        _page._set(const [], selected);
    }
  }

  Future<void> start() async {
    try {
      await _frame();
      await _post('/ready', {'t': DateTime.now().millisecondsSinceEpoch});
    } catch (_) {
      // No harness listening: leave the screen up and do nothing more.
      return;
    }

    for (;;) {
      final command = await _request('GET', '/cmd?app=$appId') as Map<String, Object?>;
      try {
        switch (command['cmd']) {
          case 'run':
            final op = command['op'] as String;
            _setup(op);
            await _frame();
            await Future<void>.delayed(const Duration(milliseconds: 50));
            final stopwatch = Stopwatch()..start();
            _run(op);
            await _frame();
            stopwatch.stop();
            await _post('/result', {'cmd': 'run', 'op': op, 'ms': stopwatch.elapsedMicroseconds / 1000});
          case 'state':
            final n = command['rows'] as int;
            _page._set(n > 0 ? build(n) : const []);
            await _frame();
            await _post('/result', {'cmd': 'state', 'rows': n});
          case 'quit':
            await _post('/result', {'cmd': 'quit'});
            exit(0);
        }
      } catch (error) {
        await _post('/result', {'error': '$error'});
      }
    }
  }
}
