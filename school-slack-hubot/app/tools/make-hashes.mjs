// SHA256SUMS.txt 生成（配布物の改ざん確認用）。個人情報は含めない。
import {createHash} from 'node:crypto';import {readFileSync,readdirSync,statSync,writeFileSync} from 'node:fs';import {join,relative} from 'node:path';
const root=process.argv[2]||'.';const out=[];
const skip=new Set(['node_modules','target','.git']);
(function walk(d){for(const n of readdirSync(d).sort()){if(skip.has(n))continue;const f=join(d,n);const s=statSync(f);
if(s.isDirectory())walk(f);else if(!f.endsWith('SHA256SUMS.txt'))out.push(createHash('sha256').update(readFileSync(f)).digest('hex')+'  '+relative(root,f));}})(root);
writeFileSync(join(root,'SHA256SUMS.txt'),out.join('\n')+'\n');console.log(out.length+' files');
