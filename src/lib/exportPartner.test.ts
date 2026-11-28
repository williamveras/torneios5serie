import { expect, it } from "vitest";
import * as XLSX from "xlsx-js-style";
import { buildGeneralTxt, buildPhaseTxt, buildWorkbook, type BuildCtx } from "./exportPartner";
const player = (id:string,nick=id) => ({ id,nome_completo:id,nick_playroom:nick,is_team:false });
const row = (id:string,points:number,mesa:number,pen="Sem penalidades") => ({id,player_id:id,fase:"Fase de Grupos",grupo:"1",rodada:1,pontos_jogo:points,pontos_mesa:mesa,penalidades:pen,comentario:null,data_partida:"2026-11-28",horario:"12:00",created_at:"2026-11-28"});
function context():BuildCtx { return {players:[player("a"),player("b")],teamMembers:[],matchups:[],results:[row("a",3,100),row("b",3,10)],tournamentName:"Test",lowerWins:true}; }
it("exports the configured ranking, zero penalties and real win counts", () => {
 const ctx=context(); const text=buildGeneralTxt(ctx,[1]);
 expect(text.indexOf("\nb\n")).toBeLessThan(text.indexOf("\na\n"));
 expect(text).toContain("Número de vitórias: 1");
 const wb=XLSX.read(buildWorkbook(ctx,"Fase de Grupos",[1,2],true),{type:"array"});
 const data=XLSX.utils.sheet_to_json<any>(wb.Sheets.Geral,{range:1});
 expect(data[0]["Penalidades sofridas"]).toBe(0);
 expect(data[0]["Número de vitórias"]).toBe(1);
 expect(data[0].Nome).toBe("b");
});
it("keeps players with identical nicknames separate and places withdrawals last", () => {
 const ctx=context();ctx.players=[{...player("a","Same"),eliminado:true,elimination_reason:"withdrawal"},player("b","Same")];
 const text=buildGeneralTxt(ctx,[1]);expect(text.match(/\nSame\n/g)).toHaveLength(2);
 expect(text.lastIndexOf("Desistente")).toBeGreaterThan(text.indexOf("Same"));
});
it("does not eliminate a semifinal loser or a player awaiting an opponent result", () => {
 const ctx=context();ctx.results=[{...row("a",3,20),fase:"Semifinal"},{...row("b",0,10),fase:"Semifinal",comentario:"Observação da partida"}];
 ctx.matchups=[{id:"m",fase:"Semifinal",player1_id:"a",player2_id:"b",mesa_numero:12,created_at:"2026-11-28"}];
 const text=buildPhaseTxt(ctx,"Semifinal");expect(text).toContain("Disputará o terceiro lugar");expect(text).toContain("Mesa 12");expect(text).toContain("Observação da partida");expect(text).not.toContain("Eliminado");
 ctx.results=ctx.results.slice(1);expect(buildPhaseTxt(ctx,"Semifinal")).toContain("Aguardando resultado");
});
