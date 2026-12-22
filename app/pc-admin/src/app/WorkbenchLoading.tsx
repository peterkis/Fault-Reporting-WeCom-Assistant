import {LoadingStatus} from '../design/components/Skeleton/Skeleton';

export function WorkbenchLoading({slow=false,onRetry}:{slow?:boolean;onRetry?:()=>void}){
  return <div className="workbench-startup" data-startup>
    <LoadingStatus label="正在进入工作台" slow={slow} {...(onRetry?{onRetry}:{})}>
      <span className="loader" aria-hidden="true"/>
    </LoadingStatus>
  </div>;
}
