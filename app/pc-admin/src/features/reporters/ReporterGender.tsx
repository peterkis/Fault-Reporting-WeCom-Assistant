import type {WorkbenchCard} from '../../api/client';
import {GenderIcon} from '../../design/components/GenderIcon/GenderIcon';
import {getHoverItemDeniedStatus,useDeniedItemsRevision} from '../hover-cards/denied-items';

/** Show only evidence returned with this item. A denial can precede a board refresh. */
export function ReporterGender({item,principalId,showSource=false}:{
  item:WorkbenchCard;principalId:string;showSource?:boolean;
}){
  useDeniedItemsRevision();
  const sex=item.reporter_sex;
  if(!sex||getHoverItemDeniedStatus(principalId,item))return null;
  const source=sex.source==='LATER_LOOKUP'?'事后核实':sex.source==='HISTORICAL_EVIDENCE'?'历史补录':null;
  return <span className="ds-reporter-gender" data-tip={source??undefined}>
    <GenderIcon gender={sex.value}/>
    {showSource&&source?<small>{source}</small>:null}
  </span>;
}
