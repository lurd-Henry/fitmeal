export function canCreateOrder(source:'web'|'staff',staffAuthenticated:boolean){return source==='web'||staffAuthenticated}
export function calculateTotalCents(lines:{priceCents:number;quantity:number}[]){return lines.reduce((sum,line)=>sum+line.priceCents*line.quantity,0)}
export function shouldRecordPrintAttempt(previousStatus?:string){return previousStatus!=='ready'}
