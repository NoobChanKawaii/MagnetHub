import test from 'node:test'; import assert from 'node:assert/strict';
import { APP_VERSION } from '../src/session.js';
import { defaultSettings } from '../src/local-api.js';
import { loadCollectConfig } from '../src/run-check.js';
test('v33 version display matches numeric',()=>assert.match(APP_VERSION,/^2026-12-11 login-gate v\d+$/));
test('collectors default all on',async()=>{const s=defaultSettings({collectors:{gmail:{enabled:false},nlobby:{enabled:false}}});assert.equal(s.collectors.gmail.enabled,true);assert.equal(s.collectors.nlobby.enabled,true);const c=await loadCollectConfig({get:async()=>({})});assert.deepEqual(c.enabled,{slack:true,gmail:true,nlobby:true});});
