'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { AgendaCheia, parseCsvAgenda } = require('./engine');
const { createAdapter } = require('./adapters');

/** Persistência local JSON com escrita atômica (tmp + rename). Sem banco, sem custo. */
function saveEngine(engine, file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  engine.saveState(tmp);
  fs.renameSync(tmp, file);
  return file;
}

function loadOrSeed({ dataDir, adapterName = 'simulated' }) {
  const stateFile = path.join(dataDir, 'state.json');
  const adapter = createAdapter(adapterName);
  if (fs.existsSync(stateFile)) {
    return { engine: AgendaCheia.loadState(stateFile, adapter), stateFile, seeded: false };
  }
  const clinic = JSON.parse(fs.readFileSync(path.join(dataDir, 'clinic.json'), 'utf8'));
  const appointments = parseCsvAgenda(fs.readFileSync(path.join(dataDir, 'agenda.csv'), 'utf8'));
  const engine = new AgendaCheia({ clinic, appointments, adapter });
  saveEngine(engine, stateFile);
  return { engine, stateFile, seeded: true };
}

module.exports = { saveEngine, loadOrSeed };
