import {test} from 'node:test';
import {contactReviewBrowser} from './helpers/manual-directory-contact-browser.mjs';

test('MRD-29 unchanged recovery, repeated change, lost confirmation and explicit self-handling share the original intent',
  {timeout:120000},()=>contactReviewBrowser(false));
test('MRD-29 a same-name conflict or lost access during confirmation cannot bind a different member',
  {timeout:120000},()=>contactReviewBrowser(true));
