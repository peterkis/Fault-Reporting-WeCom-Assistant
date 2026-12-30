import {Mars,Venus} from 'lucide-react';
import './gender-icon.css';

export function GenderIcon({gender}:{gender:'MALE'|'FEMALE'|null|undefined}){
  if(gender!=='MALE'&&gender!=='FEMALE')return null;
  const Icon=gender==='MALE'?Mars:Venus;
  return <Icon className="ds-gender-icon" data-gender={gender} role="img"
    aria-label={gender==='MALE'?'男性':'女性'} focusable="false"/>;
}
