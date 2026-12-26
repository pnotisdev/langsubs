// A small AnkiConnect with a few cards, which records the notes added to it.
import http from 'node:http';

const CARDS = { known: ['気', '大丈夫', '一緒', '宿題', '証拠', '彼女', 'この前', '食べる'], learning: ['約束', '破る'], new: ['校庭', '仕方ない'] };

export async function mockAnki() {
  const notes = Object.values(CARDS).flat().map((word, i) => ({ noteId: i + 1, modelName: 'Lapis', mod: 1, fields: { Expression: { value: word, order: 0 } } })), added = [], files = new Map();
  const find = words => notes.filter(note => words.includes(note.fields.Expression.value)).map(note => note.noteId);
  const actions = {
    version: () => 6, deckNames: () => ['日本語::Mining'], modelNames: () => ['Lapis'], modelFieldNames: () => ['Expression'],
    findNotes: ({ query }) => query.includes('ivl>=') ? find(CARDS.known) : query.includes('ivl<') ? find(CARDS.learning) : query.includes('is:new') ? find(CARDS.new) : notes.map(note => note.noteId),
    notesInfo: ({ notes: ids }) => notes.filter(note => ids.includes(note.noteId)),
    notesModTime: ({ notes: ids }) => ids.map(noteId => ({ noteId, mod: 1 })),
    canAddNotesWithErrorDetail: ({ notes: wanted }) => wanted.map(({ fields }) => Object.values(CARDS).flat().includes(fields.Expression) || added.some(note => note.fields.Expression === fields.Expression)
      ? { canAdd: false, error: 'cannot create note because it is a duplicate' } : { canAdd: true }),
    storeMediaFile: ({ filename, data }) => { files.set(filename, Buffer.from(data, 'base64')); return filename; },
    addNote: ({ note }) => { added.push(note); return 1000 + added.length; },
  };
  const server = http.createServer((request, response) => {
    let body = '';
    request.on('data', chunk => { body += chunk; }).on('end', () => {
      const { action, params = {} } = JSON.parse(body);
      response.end(JSON.stringify(actions[action] ? { result: actions[action](params), error: null } : { result: null, error: `unsupported action ${action}` }));
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${server.address().port}`, added, files, close: () => server.close() };
}
