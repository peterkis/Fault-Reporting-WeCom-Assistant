// Separate verification host only. The product imports the extension directly.
import {readonlyVerificationEntry} from './p2-g2-readonly-verification-entry.mjs';
import {createWeComOAuthServer} from './p2-g2-wecom-oauth-server.mjs';
import {createYxxMemberExtension,type YxxMemberExtensionOptions} from './yxx-member-extension.mjs';
export {createYxxMemberExtension,type YxxMemberExtensionOptions};

// Reuse the single existing server; do not mount Workbench, commands, Worker or Gateway.
export function createYxxReadonlyServer(options:YxxMemberExtensionOptions){
  const extension=createYxxMemberExtension({...options,feedbackProfile:null,botReporterFeedbackEnabled:false},readonlyVerificationEntry);
  const server=createWeComOAuthServer({oauth:options.oauth,publicOrigin:options.publicOrigin,
    memberHandler:extension.handler,profile:'MEMBER_TICKET_READONLY'});
  server.once('close',()=>extension.close());return server;
}
