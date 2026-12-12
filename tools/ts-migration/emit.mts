import path from 'node:path';
import {fileURLToPath} from 'node:url';
import ts from 'typescript';
import {identity,parsedConfig,program,sourceRoot} from './common.mjs';

/** The same strict compiler program, released before the browser build starts. */
export function emitMigrationSource(root:string):void {
  const result=program(root,'tsconfig.migration.json').emit();
  if(result.emitSkipped||result.diagnostics.length)throw new Error('MIGRATION_EMIT_FAILED');
}

/**
 * Emit after the same gate process completed the full strict program for this exact input hash.
 * Every emitted byte matches the checked emit (verbatimModuleSyntax keeps emit syntax-directed);
 * the determinism comparison still binds both builds of a gate.
 */
export function emitAfterStrictProof(root:string,inputHash:string):void {
  if(identity(root).input_hash!==inputHash)throw new Error('MIGRATION_STRICT_PROOF_INPUT_DRIFT');
  const config=parsedConfig(root,'tsconfig.migration.json');
  const unchecked=ts.createProgram(config.fileNames,{...config.options,noCheck:true});
  if(unchecked.getSyntacticDiagnostics().length||unchecked.getOptionsDiagnostics().length)throw new Error('MIGRATION_EMIT_FAILED');
  const result=unchecked.emit();
  if(result.emitSkipped||result.diagnostics.length)throw new Error('MIGRATION_EMIT_FAILED');
  if(identity(root).input_hash!==inputHash)throw new Error('MIGRATION_STRICT_PROOF_INPUT_DRIFT');
}

export function checkMigrationTypes(root:string):void {
  program(root,'tsconfig.tools.json');
  program(root,'tsconfig.migration.json');
  program(root,'tsconfig.type-tests.json');
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const args=process.argv.slice(2);
  const proven=args.length===4&&args[2]==='--after-strict-proof'&&/^[0-9a-f]{64}$/u.test(args[3]??'');
  if((args.length!==2&&args.length!==3&&!proven)||args[0]!=='--root'||!args[1]||(args.length===3&&args[2]!=='--types'))throw new Error('MIGRATION_EMIT_INPUT_INVALID');
  const root=sourceRoot(args[1]);
  console.log('MIGRATION_EMIT_CHILD '+JSON.stringify({pid:process.pid,executable:process.execPath,argv:process.argv.slice(1),root}));
  if(args[2]==='--types')checkMigrationTypes(root);else if(proven)emitAfterStrictProof(root,args[3]??'');else emitMigrationSource(root);
  console.log('MIGRATION_EMIT_COMPLETED '+JSON.stringify({pid:process.pid,status:args[2]==='--types'?'COMPLETE_STRICT_TYPES_SUCCEEDED':proven?'EMIT_AFTER_STRICT_PROOF_SUCCEEDED':'STRICT_EMIT_SUCCEEDED'}));
}
