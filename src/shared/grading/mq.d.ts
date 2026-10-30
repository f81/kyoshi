// Type declarations for the mcpq math grader ported in mq.js.
declare namespace MQ {
	interface GradeQuery {
		id: string;
		answers: string[];
		tolerance?: { abs?: number; rel?: number };
		log?: string;
	}
	interface GradeResult {
		ok: boolean;
		exact?: boolean;
		error?: string;
		msg?: string;
		empty?: boolean;
	}
}
export declare const MQ: {
	grade(q: MQ.GradeQuery, input: string): MQ.GradeResult;
	checkKey(src: string, log?: string): string | null;
	parse(src: string): unknown;
	tex(ast: unknown, logBase: number): string;
};
export default MQ;
