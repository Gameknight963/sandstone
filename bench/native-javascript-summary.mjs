import {readFile,writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const median=values=>{const sorted=[...values].sort((a,b)=>a-b),mid=sorted.length>>1;return sorted.length%2?sorted[mid]:(sorted[mid-1]+sorted[mid])/2;};
const geometricMean=values=>Math.exp(values.reduce((sum,value)=>sum+Math.log(value),0)/values.length);
export function summarize(report){
  return Object.fromEntries(Object.entries(report.browsers).map(([name,browser])=>{
    const rows=browser.trials[0].results.map(row=>{
      const runs=browser.trials.map(trial=>trial.results.find(value=>value.id===row.id&&value.operation===row.operation));
      const medianMs=Object.fromEntries(Object.keys(row.timing).map(variant=>[variant,median(runs.map(run=>run.timing[variant].medianMs))]));
      const perTrialSpeedup=runs.map(run=>({js:run.timing.js?run.timing.js.medianMs/run.timing.current.medianMs:undefined,previous:run.timing.previous?run.timing.previous.medianMs/run.timing.current.medianMs:undefined}));
      return {id:row.id,kind:row.kind,operation:row.operation,medianMs,
        jsToCurrent:medianMs.js===undefined?undefined:geometricMean(perTrialSpeedup.map(run=>run.js)),
        previousToCurrent:medianMs.previous===undefined?undefined:geometricMean(perTrialSpeedup.map(run=>run.previous)),
        perTrialSpeedup};
    });
    const libraries=rows.filter(row=>row.kind==='library'&&row.operation==='rewrite');
    return [name,{rows,libraryGeometricMeanSpeedup:{jsToCurrent:geometricMean(libraries.map(row=>row.jsToCurrent)),previousToCurrent:geometricMean(libraries.map(row=>row.previousToCurrent))}}];
  }));
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const path=process.argv[2];if(!path)throw new Error('Pass a benchmark results.json path');
  const report=JSON.parse(await readFile(path,'utf8'));report.summary=summarize(report);
  await writeFile(path,JSON.stringify(report,null,2)+'\n');
  for(const [name,summary]of Object.entries(report.summary)){
    console.log(name+' library geometric means: '+JSON.stringify(summary.libraryGeometricMeanSpeedup));
    for(const row of summary.rows)console.log(JSON.stringify({browser:name,...row}));
  }
}
