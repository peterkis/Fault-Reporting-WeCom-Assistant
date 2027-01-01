import {ReporterComboBox} from './ReporterComboBox';
import {RecentReporterTickets} from './RecentReporterTickets';
import type {useReporterSelection} from './use-reporter-selection';
import {Checkbox,Fieldset,Input,Label,ListBox,TextArea} from '@heroui/react';
import {useEffect,useRef,type ReactNode} from 'react';
import {useNavigationType} from 'react-router';
import {WorkbenchSelect} from '../../app/WorkbenchSelect';
import type {ManualReportInput} from '../../contracts/workbench-manual-report-browser-contracts.mjs';
import {RequiredMark,type useManualReportValidation} from './ManualReportValidation';

interface FieldsProps {
  value:ManualReportInput;
  change:(value:ManualReportInput)=>void;
  validation:ReturnType<typeof useManualReportValidation>;
  disabled:boolean;
  draftStatus:string;
  team?:ReactNode;
  lookup?:ReturnType<typeof useReporterSelection>['lookup'];
}

/** Both modes share presentation, while each owner keeps its own draft, permissions and command. */
export function ManualReportFields({value,change,validation,disabled,draftStatus,team,lookup}:FieldsProps){
  const name=useRef<HTMLInputElement>(null);
  const navigation=useNavigationType();
  const entry=useRef(navigation!=='POP');
  useEffect(()=>{
    if(!entry.current||disabled||draftStatus==='loading')return;
    entry.current=false;
    // Switching a populated form can start an autosave before the team list loads.
    // Only that explicit mode switch may move focus after a save.
    const switchToTeam=team&&navigation==='REPLACE'&&(draftStatus==='saving'||draftStatus==='saved');
    if(document.activeElement!==document.body||(!switchToTeam&&draftStatus!=='disabled'&&draftStatus!=='ready'))return;
    const first=team?name.current?.form?.querySelector<HTMLElement>('[data-manual-team] [data-slot=select-trigger]'):name.current;
    first?.focus({preventScroll:true});
  },[disabled,draftStatus,navigation,team]);

  return <><Fieldset disabled={disabled}>
    <Fieldset.Legend className="sr-only">本次报修情况</Fieldset.Legend>
    <div className="manual-report-fields">
      <WorkbenchSelect label="来源" aria-label="报修来源" value={value.source} onChange={event=>change({...value,source:event==='ON_SITE'?'ON_SITE':'PHONE'})} isDisabled={disabled}>
        <ListBox.Item id="PHONE" textValue="电话代录">电话代录<ListBox.ItemIndicator/></ListBox.Item>
        <ListBox.Item id="ON_SITE" textValue="现场代录">现场代录<ListBox.ItemIndicator/></ListBox.Item>
      </WorkbenchSelect>
      {lookup?<ReporterComboBox {...lookup} name={name} validation={validation} disabled={disabled}
        value={value.name} onEdit={text=>change({...value,name:text})}/>:
      <Label><span>报修人姓名<RequiredMark/></span>
        <Input data-manual-reporter-name aria-label="报修人姓名" {...validation.inputProps('name')} ref={name} required autoComplete="off"
          value={value.name} onChange={event=>change({...value,name:event.target.value})}/>
        {validation.errorNode('name')}
      </Label>}
        <Label><span>联系方式<RequiredMark/></span><Input aria-label="联系方式" placeholder="手机或内线" {...validation.inputProps('contact')} required value={value.contact} onChange={event=>change({...value,contact:event.target.value})}/>{validation.errorNode('contact')}</Label>
    </div>
    <div className="manual-report-place">
      <Label>报修人科室（可不填）<Input aria-label="报修人科室" value={value.department} onChange={event=>change({...value,department:event.target.value})}/></Label>
      <div className="manual-location">
        <Label><span>位置{!value.unknown?<RequiredMark/>:null}</span>
          <Input aria-label="故障位置" placeholder={value.unknown?'待现场确认':'楼栋、楼层或房间'} {...validation.inputProps('location')} required={!value.unknown} disabled={value.unknown||disabled} value={value.location} onChange={event=>change({...value,location:event.target.value})}/>
          {validation.errorNode('location')}
        </Label>
        <Checkbox aria-label="位置暂不清楚" isSelected={value.unknown} onChange={event=>change({...value,unknown:event})} isDisabled={disabled} className="manual-report-check">
          <Checkbox.Content><Checkbox.Control><Checkbox.Indicator/></Checkbox.Control>位置暂不清楚</Checkbox.Content>
        </Checkbox>
      </div>
    </div>
    {team}
    {team?validation.errorNode('team'):null}
    <Label><span>故障描述<RequiredMark/></span>
      <TextArea aria-label="故障描述" placeholder="简述故障现象" {...validation.inputProps('description')} required rows={4} value={value.description} onChange={event=>change({...value,description:event.target.value})}/>
      {validation.errorNode('description')}
      <small id="manual-description-hint">不填写患者资料、口令或其它敏感业务记录。<span>{Array.from(value.description).length} / 4000</span></small>
    </Label>
  </Fieldset>
    {/* HeroUI toggles a provider inside a disabled Fieldset. Keep the same
        authorized selection mounted while a restored team loads. */}
    {lookup?.verified?<RecentReporterTickets key={lookup.verified.selection_ref} selected={lookup.verified}
      csrf={lookup.csrf} onUnauthorized={lookup.onUnauthorized} disabled={disabled}/>:null}
  </>;
}
