const {randomInt}=require('node:crypto');
async function listenMaintenance(server){
    for(let attempt=1;attempt<=8;attempt++){
        try {
            await new Promise((resolve,reject)=>{
                const error=value=>{server.off('listening',listening);reject(value)};
                const listening=()=>{server.off('error',error);resolve()};
                server.once('error',error);server.once('listening',listening);
                server.listen(randomInt(49152,65536),'127.0.0.1');
            });
            return 'http://127.0.0.1:'+server.address().port;
        } catch(error) {
            console.error('Isolated port attempt '+attempt+': '+error.code);
            if(attempt===8||!['EADDRINUSE','EACCES'].includes(error.code))throw error;
        }
    }
}
module.exports={listenMaintenance};
