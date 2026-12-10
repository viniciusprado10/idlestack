// Migração da pasta de dados para o nome novo (IdleStack) sem perder contas nem sessões.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { APP_USER_MODEL_ID, legacyUserDataDir, looksLikeAppProfile } from '../src/main/migrate.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'idlex-migra-'));
const seed = (dir) => {
  fs.mkdirSync(path.join(dir, 'Partitions', 'acct-a'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'config.json'), '{"version":1,"accounts":[{"id":"a"}]}');
  fs.writeFileSync(path.join(dir, 'Partitions', 'acct-a', 'Cookies'), 'sessao');
};

describe('pasta de dados: MultiDeck/meu-deck → IdleStack', () => {
  it('renomeia MultiDeck para IdleStack, com contas e sessões', () => {
    const appData = tmp();
    seed(path.join(appData, 'MultiDeck'));
    expect(legacyUserDataDir(appData, path.join(appData, 'IdleStack'))).toBeNull();
    expect(fs.existsSync(path.join(appData, 'MultiDeck'))).toBe(false);
    expect(fs.readFileSync(path.join(appData, 'IdleStack', 'config.json'), 'utf8')).toContain('"a"');
    expect(fs.readFileSync(path.join(appData, 'IdleStack', 'Partitions', 'acct-a', 'Cookies'), 'utf8')).toBe('sessao');
  });

  it('renomeia meu-deck quando não há MultiDeck; MultiDeck tem preferência sobre meu-deck', () => {
    const a = tmp();
    seed(path.join(a, 'meu-deck'));
    expect(legacyUserDataDir(a, path.join(a, 'IdleStack'))).toBeNull();
    expect(fs.existsSync(path.join(a, 'IdleStack', 'config.json'))).toBe(true);

    const b = tmp();
    seed(path.join(b, 'MultiDeck'));
    fs.mkdirSync(path.join(b, 'meu-deck'));
    legacyUserDataDir(b, path.join(b, 'IdleStack'));
    expect(fs.existsSync(path.join(b, 'meu-deck'))).toBe(true); // a mais antiga fica intacta
    expect(fs.existsSync(path.join(b, 'IdleStack', 'Partitions'))).toBe(true);
  });

  it('pasta provisória vazia ("Multi Idle") não ganha da MultiDeck com contas; com dados, ela é a escolhida', () => {
    const a = tmp();
    seed(path.join(a, 'MultiDeck'));
    fs.mkdirSync(path.join(a, 'Multi Idle', 'Cache'), { recursive: true });
    expect(legacyUserDataDir(a, path.join(a, 'IdleStack'))).toBeNull();
    expect(fs.existsSync(path.join(a, 'IdleStack', 'Partitions', 'acct-a'))).toBe(true);
    expect(fs.existsSync(path.join(a, 'MultiDeck'))).toBe(false);

    const b = tmp();
    seed(path.join(b, 'Multi Idle'));
    fs.mkdirSync(path.join(b, 'MultiDeck'));
    expect(legacyUserDataDir(b, path.join(b, 'IdleStack'))).toBeNull();
    expect(fs.existsSync(path.join(b, 'IdleStack', 'config.json'))).toBe(true);
    expect(fs.existsSync(path.join(b, 'Multi Idle'))).toBe(false);
  });

  it('pasta nova já tem contas: não mexe em nada', () => {
    const appData = tmp();
    seed(path.join(appData, 'MultiDeck'));
    seed(path.join(appData, 'IdleStack'));
    expect(legacyUserDataDir(appData, path.join(appData, 'IdleStack'))).toBeNull();
    expect(fs.existsSync(path.join(appData, 'MultiDeck', 'config.json'))).toBe(true);
  });

  it('pasta nova vazia (criada antes de migrar) não esconde as contas antigas: vai para o lado', () => {
    const appData = tmp();
    seed(path.join(appData, 'MultiDeck'));
    const novo = path.join(appData, 'IdleStack');
    fs.mkdirSync(path.join(novo, 'Cache'), { recursive: true });
    fs.writeFileSync(path.join(novo, 'config.json'), '{"accounts":[],"extensions":[]}');
    expect(legacyUserDataDir(appData, novo, fs, 123)).toBeNull();
    expect(fs.readFileSync(path.join(novo, 'Partitions', 'acct-a', 'Cookies'), 'utf8')).toBe('sessao');
    expect(fs.existsSync(path.join(appData, 'IdleStack.vazia-123', 'Cache'))).toBe(true);
    expect(fs.existsSync(path.join(appData, 'MultiDeck'))).toBe(false);
  });

  it('config.json ilegível na pasta nova conta como dados (não mexe)', () => {
    const appData = tmp();
    seed(path.join(appData, 'MultiDeck'));
    fs.mkdirSync(path.join(appData, 'IdleStack'));
    fs.writeFileSync(path.join(appData, 'IdleStack', 'config.json'), '{quebrado');
    expect(legacyUserDataDir(appData, path.join(appData, 'IdleStack'))).toBeNull();
    expect(fs.existsSync(path.join(appData, 'MultiDeck', 'config.json'))).toBe(true);
  });

  it('sem pasta antiga: nada a fazer', () => {
    const appData = tmp();
    expect(legacyUserDataDir(appData, path.join(appData, 'IdleStack'))).toBeNull();
  });

  it('pasta de dados personalizada (fora de appData) nunca recebe a pasta antiga', () => {
    const appData = tmp();
    seed(path.join(appData, 'MultiDeck'));
    const custom = path.join(tmp(), 'perfil');
    expect(legacyUserDataDir(appData, custom)).toBeNull();
    expect(fs.existsSync(path.join(appData, 'MultiDeck', 'config.json'))).toBe(true);
    expect(fs.existsSync(custom)).toBe(false);
  });

  it('renomeação falhou (pasta em uso): continua usando a antiga', () => {
    const appData = '/x';
    const fake = {
      existsSync: (p) => p === path.join(appData, 'MultiDeck'),
      readFileSync: () => '{"version":1,"accounts":[]}',
      renameSync: () => {
        throw new Error('EBUSY');
      },
    };
    expect(legacyUserDataDir(appData, path.join(appData, 'IdleStack'), fake)).toBe(path.join(appData, 'MultiDeck'));
  });

  it('rodada 8: pasta antiga sem config.json, ilegível ou com outra forma nunca é adotada', () => {
    for (const cfg of [null, '{quebrado', '{"accounts":[]}', '{"version":1}', '[]', '{"version":2,"accounts":[]}']) {
      const a = tmp();
      const old = path.join(a, 'MultiDeck');
      fs.mkdirSync(path.join(old, 'Partitions'), { recursive: true });
      if (cfg !== null) fs.writeFileSync(path.join(old, 'config.json'), cfg);
      expect(legacyUserDataDir(a, path.join(a, 'IdleStack'))).toBeNull();
      expect(fs.existsSync(old)).toBe(true);
      expect(fs.existsSync(path.join(a, 'IdleStack'))).toBe(false);
    }
    const b = tmp();
    fs.mkdirSync(path.join(b, 'MultiDeck'));
    fs.writeFileSync(path.join(b, 'MultiDeck', 'config.json'), '{"version":1,"accounts":[]}');
    expect(looksLikeAppProfile(path.join(b, 'MultiDeck'))).toBe(true);
  });

  it('1.1.0: IdleX → IdleStack; IdleX com dados ganha de MultiDeck; pasta IdleX sem config.json do app fica', () => {
    const a = tmp();
    seed(path.join(a, 'IdleX'));
    seed(path.join(a, 'MultiDeck'));
    expect(legacyUserDataDir(a, path.join(a, 'IdleStack'))).toBeNull();
    expect(fs.existsSync(path.join(a, 'IdleX'))).toBe(false);
    expect(fs.existsSync(path.join(a, 'MultiDeck'))).toBe(true);
    expect(fs.readFileSync(path.join(a, 'IdleStack', 'Partitions', 'acct-a', 'Cookies'), 'utf8')).toBe('sessao');
    const b = tmp();
    fs.mkdirSync(path.join(b, 'IdleX'));
    fs.writeFileSync(path.join(b, 'IdleX', 'outro.txt'), 'de outro programa');
    expect(legacyUserDataDir(b, path.join(b, 'IdleStack'))).toBeNull();
    expect(fs.existsSync(path.join(b, 'IdleX', 'outro.txt'))).toBe(true);
    expect(fs.existsSync(path.join(b, 'IdleStack'))).toBe(false);
  });

  it('AppUserModelID novo', () => {
    expect(APP_USER_MODEL_ID).toBe('IdleStack');
  });
});
