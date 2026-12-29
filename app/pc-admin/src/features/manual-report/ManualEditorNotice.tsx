import {useState} from 'react';
import type {ManualEditorState} from '../drafts/use-manual-editor';
import {Button} from '../../design/components/Button/Button';

export function ManualEditorNotice({editor,retry}:{editor:{state:ManualEditorState;focus:()=>void};retry:()=>void}){
  const [requested,setRequested]=useState(false);
  if(editor.state==='owned'||editor.state==='opening')return null;
  return <div data-manual-editor={editor.state} className="manual-report-controls">
    <span role="status">{editor.state==='occupied'
      ?requested?'已请求切回，如未切换请手动打开原窗口。':'此草稿正在另一个窗口编辑，本页只读。'
      :editor.state==='lost'?'编辑资格已失效，本页内容可能过时。重新编辑将载入最近保存的内容。'
      :'暂时无法确认本机草稿的编辑资格，当前只读。'}</span>
    {editor.state==='occupied'?<Button type="button" data-action="focus-manual-editor" tone="ghost" onPress={()=>{editor.focus();setRequested(true);}}>切回原窗口</Button>:null}
    <Button type="button" data-action="retry-manual-editor" tone="secondary" onPress={retry}>重新尝试编辑</Button>
  </div>;
}
