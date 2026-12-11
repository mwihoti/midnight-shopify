// Circuit compatibility of OUR Compact 0.36.1 build with the Hushh contracts deployed on preprod.
//
// The vectors below were computed once (2026-12-11) by EXECUTING the compiled modules that ship inside
// the upstream repository at commit 451c67c (packages/sdk/src/contracts/managed/{hushh_vault,
// night_registry}/index.js, the exact modules the preprod deployment and the Hushh frontend use). That
// was a deliberate one-off: the modules were copied into a throwaway directory outside both this
// repository and the reference checkout, run with a short node script, and deleted. Nothing from the
// reference clone is executed by this repository's build, tests or CI (THREAT_MODEL T31). A second,
// independent check (fresh-clone audit): our 0.36.1 build's .zkir files are byte-identical to
// upstream's committed ones and contract/index.js differs only in source line numbers.
// If our recompilation ever produced different pure circuit outputs, every commitment we hand to a
// buyer would be unclaimable by the merchant, so this test is the gate for any toolchain change here.
import { describe, expect, it } from 'vitest';

import * as Registry from '../vendor/hushh-sdk/src/contracts/registry.js';
import * as Vault from '../vendor/hushh-sdk/src/contracts/vault.js';
import { deriveKeys } from '../vendor/hushh-sdk/src/keys.js';
import { commitmentHex } from '../vendor/hushh-sdk/src/notes.js';

const bytes32 = (fn: (i: number) => number): Uint8Array =>
  Uint8Array.from({ length: 32 }, (_, i) => fn(i));
const SK = {
  skZero: bytes32(() => 0),
  skSeq: bytes32((i) => i),
  skFf: bytes32(() => 0xff),
  skText: new TextEncoder().encode('veilcommerce-hushh-compat-vec01!'),
} as const;
const RHO = {
  one: 1n,
  small: 0x1234_5678n,
  big31: (1n << 247n) + 0x6d7a_f00dn,
  max31: (1n << 248n) - 1n, // largest value randomRho() (31 random bytes) can produce
} as const;

// `compact compile +0.36.1` of contracts/hushh_vault.compact must reproduce these (upstream build).
const OWNER_KEY: Record<keyof typeof SK, bigint> = {
  skZero: 13789883141518289688606577338530245936354899465691202008424240600366679253932n,
  skSeq: 21619702345515540461971464918691012330107983845655742065199961147560465632698n,
  skFf: 17408194736422184427261745509135848016368635934913286908320896940750421035367n,
  skText: 6805415014853434461466922102546682111168874049743665565783118386505802656408n,
};
const NOTE_COMMITMENT: Record<`${keyof typeof SK}/${keyof typeof RHO}`, bigint> = {
  'skZero/one': 15688513497763875045316993772181944711941504409803078248390049050363665385915n,
  'skZero/small': 23051476111817210292511224276602506560389167800129625596174197861393773056817n,
  'skZero/big31': 31938435333600292632115044823886070324185413060360721948834883305498276835216n,
  'skZero/max31': 19082646246275755785171244918440147894597341726901333314074397769982928163740n,
  'skSeq/one': 47646477201374121073463522255693503148488331770720626135616371244250007132159n,
  'skSeq/small': 22094895207005493686003075107328336374346117122093438435828518638461641502698n,
  'skSeq/big31': 18772726900263732770479930074761393952849445737331407861643603123991178497529n,
  'skSeq/max31': 6062334838476591693179008382061407651018546626162459482462957660667527425751n,
  'skFf/one': 38443129019726708019134749028844322634690340166558659844671089825367958485810n,
  'skFf/small': 38244020432596787863944907074129609056547340619623350054885837502504707440907n,
  'skFf/big31': 29819001815274225592217926299701917259898784402314285769735072009696967596880n,
  'skFf/max31': 22138802896788774202031292638569533066698308834386150296169296738086219766591n,
  'skText/one': 22169763344880502971063706327026190377661148789976009646381201947298659991066n,
  'skText/small': 2393064458786558628175959414920908992418461221279144558508936760881508600370n,
  'skText/big31': 10797758386494017971682220609391276946824231221943908842628707883096658204128n,
  'skText/max31': 16613086411209922006065704215066032746692172330303215590717410078390186288575n,
};
// contracts/night_registry.compact pure circuits (same upstream build).
const NAME_OWNER_KEY: Record<keyof typeof SK, bigint> = {
  skZero: 47941379188518748244364259774687900485579713840832698893573407154187954895579n,
  skSeq: 50280769324222853946774228936048545175906926085498915044619814098684985104492n,
  skFf: 12615833535442816001635260815999468169671488983788582425167962302341043784637n,
  skText: 1771004492118939997804448938930383830259239496120137621794232207620687488923n,
};
const ATTESTATION_MESSAGE_X_ALICE =
  23863957180765313140540262772032568943686632940837557119919884194181302148418n;
const EMAIL_ATTESTATION_MESSAGE_SKSEQ_ALICE =
  46925695954174101127648726395510615133231860079450051038683171185327292923996n;

const fixed32 = (s: string): Uint8Array => {
  const out = new Uint8Array(32);
  out.set(new TextEncoder().encode(s));
  return out;
};

describe('hushh_vault pure circuits match the upstream (preprod) build', () => {
  it.each(Object.keys(SK) as (keyof typeof SK)[])('owner_key(%s)', (k) => {
    expect(Vault.pureCircuits.owner_key(SK[k])).toBe(OWNER_KEY[k]);
  });

  it.each(Object.keys(NOTE_COMMITMENT) as (keyof typeof NOTE_COMMITMENT)[])(
    'note_commitment(%s)',
    (key) => {
      const [skName, rhoName] = key.split('/') as [keyof typeof SK, keyof typeof RHO];
      const owner = Vault.pureCircuits.owner_key(SK[skName]);
      expect(Vault.pureCircuits.note_commitment(owner, RHO[rhoName])).toBe(NOTE_COMMITMENT[key]);
    },
  );

  it('deriveKeys goes through the same owner_key, so a passport tipPk is reproducible', () => {
    const keys = deriveKeys(SK.skSeq);
    expect(keys.tipPk).toBe(Vault.pureCircuits.owner_key(keys.tipKey));
    expect(keys.nameOwner).toBe(Registry.pureCircuits.name_owner_key(keys.nameSecret));
  });

  it('commitmentHex is 32-byte big-endian hex, stable for the handle format hushh1:<commitmentHex>:...', () => {
    const hex = commitmentHex(NOTE_COMMITMENT['skZero/one']);
    expect(hex).toMatch(/^[0-9a-f]{64}$/);
    expect(BigInt(`0x${hex}`)).toBe(NOTE_COMMITMENT['skZero/one']);
  });
});

describe('night_registry pure circuits match the upstream (preprod) build', () => {
  it.each(Object.keys(SK) as (keyof typeof SK)[])('name_owner_key(%s)', (k) => {
    expect(Registry.pureCircuits.name_owner_key(SK[k])).toBe(NAME_OWNER_KEY[k]);
  });

  it('attestation_message / email_attestation_message', () => {
    expect(Registry.pureCircuits.attestation_message(fixed32('x:alice'), fixed32('alice'))).toBe(
      ATTESTATION_MESSAGE_X_ALICE,
    );
    expect(Registry.pureCircuits.email_attestation_message(SK.skSeq, fixed32('alice'))).toBe(
      EMAIL_ATTESTATION_MESSAGE_SKSEQ_ALICE,
    );
  });
});
